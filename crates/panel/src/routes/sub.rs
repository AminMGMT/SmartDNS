//! The subscriber portal: a user's status and server addresses, and self-service
//! IP binding for dynamic addresses.

use std::net::SocketAddr;

use axum::Json;
use axum::extract::{ConnectInfo, Path, State};
use axum::http::HeaderMap;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use super::canonical_ip;
use super::users::insert_ip;
use crate::AppState;
use crate::error::{ApiError, ApiResult};

#[derive(Serialize, sqlx::FromRow)]
pub struct NodeInfo {
    id: i64,
    name: String,
    /// ISO 3166 two-letter code.
    country: Option<String>,
    ipv4: Option<String>,
    ipv6: Option<String>,
    /// Hostname for DNS over HTTPS / TLS on this node, if it has one.
    dns_domain: Option<String>,
}

#[derive(Serialize)]
pub struct PortalDevice {
    id: i64,
    name: String,
    token: String,
}

#[derive(Serialize)]
pub struct Portal {
    username: String,
    status: String,
    used_bytes: i64,
    data_limit: Option<i64>,
    expire_at: Option<DateTime<Utc>>,
    reset_strategy: String,
    device_limit: Option<i32>,
    ips: Vec<String>,
    your_ip: String,
    your_ip_registered: bool,
    servers: Vec<NodeInfo>,
    devices: Vec<PortalDevice>,
    on_hold_duration_secs: Option<i64>,
    next_plan: Option<serde_json::Value>,
    page: crate::db::SubscriptionSettings,
}

/// The enabled nodes a user may use, grouped by country.
async fn servers_for(st: &AppState, user_id: i64) -> ApiResult<Vec<NodeInfo>> {
    Ok(sqlx::query_as(
        "SELECT n.id, n.name, n.country, n.public_ipv4 AS ipv4, n.public_ipv6 AS ipv6, n.dns_domain
         FROM nodes n, users u
         WHERE u.id = $1 AND NOT n.disabled AND (u.node_ids IS NULL OR n.id = ANY(u.node_ids))
         ORDER BY n.country NULLS LAST, n.name",
    )
    .bind(user_id)
    .fetch_all(&st.db)
    .await?)
}

type PortalRow = (
    i64,
    String,
    String,
    i64,
    Option<i64>,
    Option<DateTime<Utc>>,
    String,
    Option<i32>,
    Option<i64>,
    Option<serde_json::Value>,
);

async fn find(st: &AppState, token: &str) -> ApiResult<PortalRow> {
    sqlx::query_as(
        "SELECT id, username, status, used_bytes, data_limit, expire_at, reset_strategy, device_limit,
                on_hold_duration_secs, next_plan
         FROM users WHERE sub_token = $1",
    )
    .bind(token)
    .fetch_optional(&st.db)
    .await?
    .ok_or(ApiError::NotFound)
}

/// The caller's address; `X-Forwarded-For` is honoured only behind a trusted proxy.
fn caller_ip(st: &AppState, headers: &HeaderMap, peer: SocketAddr) -> String {
    if st.trust_proxy
        && let Some(ip) = headers
            .get("x-forwarded-for")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(',').next())
            .and_then(|v| canonical_ip(v).ok())
    {
        return ip;
    }
    peer.ip().to_canonical().to_string()
}

pub async fn portal(
    State(st): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Path(token): Path<String>,
) -> ApiResult<Json<Portal>> {
    let (
        id,
        username,
        status,
        used_bytes,
        data_limit,
        expire_at,
        reset_strategy,
        device_limit,
        on_hold_duration_secs,
        next_plan,
    ) = find(&st, &token).await?;
    let ips: Vec<String> =
        sqlx::query_scalar("SELECT ip FROM user_ips WHERE user_id = $1 ORDER BY created_at")
            .bind(id)
            .fetch_all(&st.db)
            .await?;
    let servers = servers_for(&st, id).await?;
    let devices: Vec<(i64, String, String)> =
        sqlx::query_as("SELECT id, name, token FROM user_devices WHERE user_id = $1 ORDER BY id")
            .bind(id)
            .fetch_all(&st.db)
            .await?;
    let page: crate::db::SubscriptionSettings =
        crate::db::setting_or_default(&st.db, "subscription").await?;
    let your_ip = caller_ip(&st, &headers, peer);
    Ok(Json(Portal {
        your_ip_registered: ips.contains(&your_ip),
        username,
        status,
        used_bytes,
        data_limit,
        expire_at,
        reset_strategy,
        device_limit,
        ips,
        your_ip,
        servers,
        devices: devices
            .into_iter()
            .map(|(id, name, token)| PortalDevice { id, name, token })
            .collect(),
        on_hold_duration_secs,
        next_plan,
        page,
    }))
}

#[derive(Deserialize, Default)]
pub struct BindBody {
    /// Address to register; the caller's own address when omitted.
    ip: Option<String>,
}

/// Registers an address. At the device limit, the oldest address is replaced, so a
/// user whose IP changed can always rebind without an admin.
pub async fn bind_ip(
    State(st): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Path(token): Path<String>,
    body: Option<Json<BindBody>>,
) -> ApiResult<Json<Portal>> {
    let (id, .., device_limit, _, _) = find(&st, &token).await?;
    let page: crate::db::SubscriptionSettings =
        crate::db::setting_or_default(&st.db, "subscription").await?;
    if !page.allow_self_ip {
        return Err(ApiError::bad("ask your provider to register this network"));
    }
    let ip = match body.and_then(|b| b.0.ip) {
        Some(ip) => canonical_ip(&ip)?,
        None => caller_ip(&st, &headers, peer),
    };
    let mut tx = st.db.begin().await?;
    sqlx::query("SELECT 1 FROM users WHERE id = $1 FOR UPDATE")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let current: Vec<String> =
        sqlx::query_scalar("SELECT ip FROM user_ips WHERE user_id = $1 ORDER BY created_at")
            .bind(id)
            .fetch_all(&mut *tx)
            .await?;
    if !current.contains(&ip) {
        if let Some(limit) = device_limit {
            if limit == 0 {
                return Err(ApiError::Forbidden);
            }
            // Token devices take slots too; only addresses are replaced.
            let (tokens,): (i64,) =
                sqlx::query_as("SELECT count(*) FROM user_devices WHERE user_id = $1")
                    .bind(id)
                    .fetch_one(&mut *tx)
                    .await?;
            if tokens >= limit as i64 {
                return Err(ApiError::Conflict(
                    "every device slot is taken by an encrypted-DNS device".into(),
                ));
            }
            let limit = limit as usize - tokens as usize;
            let excess = (current.len() + 1).saturating_sub(limit);
            for old in current.iter().take(excess) {
                sqlx::query("DELETE FROM user_ips WHERE user_id = $1 AND ip = $2")
                    .bind(id)
                    .bind(old)
                    .execute(&mut *tx)
                    .await?;
            }
        }
        insert_ip(&mut tx, id, &ip).await?;
    }
    tx.commit().await?;
    st.kick();
    portal(State(st), ConnectInfo(peer), headers, Path(token)).await
}

pub async fn unbind_ip(
    State(st): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Path((token, ip)): Path<(String, String)>,
) -> ApiResult<Json<Portal>> {
    let (id, ..) = find(&st, &token).await?;
    let ip = canonical_ip(&ip)?;
    sqlx::query("DELETE FROM user_ips WHERE user_id = $1 AND ip = $2")
        .bind(id)
        .bind(&ip)
        .execute(&st.db)
        .await?;
    st.kick();
    portal(State(st), ConnectInfo(peer), headers, Path(token)).await
}

#[derive(Deserialize)]
pub struct DeviceBody {
    name: String,
}

/// Adds a device that uses DNS over HTTPS / TLS with its own token.
pub async fn add_device(
    State(st): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Path(token): Path<String>,
    Json(b): Json<DeviceBody>,
) -> ApiResult<Json<Portal>> {
    let (id, ..) = find(&st, &token).await?;
    let u = super::users::load_for_device(&st, id).await?;
    super::users::create_device(&st, &u, &b.name).await?;
    st.kick();
    portal(State(st), ConnectInfo(peer), headers, Path(token)).await
}

pub async fn remove_device(
    State(st): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Path((token, device)): Path<(String, i64)>,
) -> ApiResult<Json<Portal>> {
    let (id, ..) = find(&st, &token).await?;
    sqlx::query("DELETE FROM user_devices WHERE user_id = $1 AND id = $2")
        .bind(id)
        .bind(device)
        .execute(&st.db)
        .await?;
    st.kick();
    portal(State(st), ConnectInfo(peer), headers, Path(token)).await
}

// ------------------------------------------------------------------ apps

/// One server in the app subscription.
#[derive(Serialize)]
pub struct ClientServer {
    id: i64,
    name: String,
    country: Option<String>,
    ipv4: Option<String>,
    ipv6: Option<String>,
    /// DNS over HTTPS URL, when the node has a DNS domain.
    doh: Option<String>,
    /// DNS over TLS hostname (port 853), when the node has a DNS domain.
    dot: Option<String>,
    /// Connected and under its data limit right now.
    available: bool,
}

/// What desktop and mobile apps read from a subscription link (docs/CLIENT_SUBSCRIPTION.md).
#[derive(Serialize)]
pub struct ClientConfig {
    format: &'static str,
    version: u32,
    title: String,
    support_url: Option<String>,
    update_interval_hours: u32,
    user: ClientUser,
    /// Name of the device whose token fills `doh` and `dot`, when `?device=` names one.
    device: Option<String>,
    servers: Vec<ClientServer>,
}

#[derive(Serialize)]
pub struct ClientUser {
    username: String,
    status: String,
    used_bytes: i64,
    data_limit: Option<i64>,
    expire_at: Option<DateTime<Utc>>,
    reset_strategy: String,
    device_limit: Option<i32>,
    on_hold_duration_secs: Option<i64>,
}

#[derive(Deserialize, Default)]
pub struct ClientQuery {
    /// A device token from `POST /api/client/{token}/devices`.
    device: Option<String>,
}

pub const CLIENT_UPDATE_HOURS: u32 = 12;

pub async fn client_config(st: &AppState, token: &str, q: &ClientQuery) -> ApiResult<ClientConfig> {
    let (id, username, status, used_bytes, data_limit, expire_at, reset_strategy, device_limit, on_hold, _) =
        find(st, token).await?;
    let (dns_token,): (String,) = sqlx::query_as("SELECT dns_token FROM users WHERE id = $1")
        .bind(id)
        .fetch_one(&st.db)
        .await?;
    let (secret, device) = match q.device.as_deref().filter(|d| !d.is_empty()) {
        Some(d) => {
            let (name,): (String,) =
                sqlx::query_as("SELECT name FROM user_devices WHERE user_id = $1 AND token = $2")
                    .bind(id)
                    .bind(d)
                    .fetch_optional(&st.db)
                    .await?
                    .ok_or_else(|| ApiError::bad("that device is not on this subscription"))?;
            (d.to_string(), Some(name))
        }
        None => (dns_token, None),
    };
    let live: Vec<(i64,)> = sqlx::query_as(
        "SELECT id FROM nodes
         WHERE status = 'connected' AND (data_limit IS NULL OR used_bytes < data_limit)",
    )
    .fetch_all(&st.db)
    .await?;
    let servers = servers_for(st, id)
        .await?
        .into_iter()
        .map(|n| ClientServer {
            doh: n.dns_domain.as_ref().map(|d| format!("https://{d}/dns-query/{secret}")),
            dot: n.dns_domain.as_ref().map(|d| format!("{secret}.{d}")),
            available: live.iter().any(|(l,)| *l == n.id),
            id: n.id,
            name: n.name,
            country: n.country,
            ipv4: n.ipv4,
            ipv6: n.ipv6,
        })
        .collect();
    let page: crate::db::SubscriptionSettings =
        crate::db::setting_or_default(&st.db, "subscription").await?;
    Ok(ClientConfig {
        format: "smartdns-subscription",
        version: 1,
        title: page.title,
        support_url: page.support_url,
        update_interval_hours: CLIENT_UPDATE_HOURS,
        user: ClientUser {
            username,
            status,
            used_bytes,
            data_limit,
            expire_at,
            reset_strategy,
            device_limit,
            on_hold_duration_secs: on_hold,
        },
        device,
        servers,
    })
}

/// The app subscription as a response, with the usage headers many apps already read.
pub async fn client_response(st: &AppState, token: &str, q: &ClientQuery) -> axum::response::Response {
    use axum::response::IntoResponse;
    match client_config(st, token, q).await {
        Ok(c) => {
            let info = format!(
                "upload=0; download={}; total={}; expire={}",
                c.user.used_bytes,
                c.user.data_limit.unwrap_or(0),
                c.user.expire_at.map(|e| e.timestamp()).unwrap_or(0)
            );
            let mut res = Json(c).into_response();
            let h = res.headers_mut();
            if let Ok(v) = info.parse() {
                h.insert("subscription-userinfo", v);
            }
            h.insert("profile-update-interval", CLIENT_UPDATE_HOURS.into());
            h.insert(axum::http::header::CACHE_CONTROL, axum::http::HeaderValue::from_static("no-store"));
            res
        }
        Err(e) => e.into_response(),
    }
}

pub async fn client(
    State(st): State<AppState>,
    Path(token): Path<String>,
    axum::extract::Query(q): axum::extract::Query<ClientQuery>,
) -> axum::response::Response {
    client_response(&st, &token, &q).await
}

#[derive(Serialize)]
pub struct NewDevice {
    id: i64,
    name: String,
    token: String,
}

/// Registers an app install as a device and returns its token, once.
pub async fn client_add_device(
    State(st): State<AppState>,
    Path(token): Path<String>,
    Json(b): Json<DeviceBody>,
) -> ApiResult<Json<NewDevice>> {
    let (id, ..) = find(&st, &token).await?;
    let u = super::users::load_for_device(&st, id).await?;
    let d = super::users::create_device(&st, &u, &b.name).await?;
    st.kick();
    Ok(Json(NewDevice {
        id: d.0,
        name: d.1,
        token: d.2,
    }))
}

/// Whether a request for a subscription link comes from an app rather than a browser.
pub fn wants_json(headers: &HeaderMap, query: Option<&str>) -> bool {
    if query.is_some_and(|q| q.split('&').any(|p| p == "format=json")) {
        return true;
    }
    let accept = headers
        .get(axum::http::header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    accept.contains("application/json") && !accept.contains("text/html")
}
