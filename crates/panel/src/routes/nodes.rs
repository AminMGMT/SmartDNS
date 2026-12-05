use std::net::{Ipv4Addr, Ipv6Addr};

use axum::Json;
use axum::extract::{Path, State};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::double;
use crate::AppState;
use crate::auth::AuthAdmin;
use crate::error::{ApiError, ApiResult};

/// A node as the API shows it; the secret is never returned.
#[derive(Serialize, sqlx::FromRow)]
pub struct NodeOut {
    id: i64,
    name: String,
    api_address: String,
    fingerprint: String,
    public_ipv4: Option<String>,
    public_ipv6: Option<String>,
    usage_coefficient: f64,
    disabled: bool,
    status: String,
    message: Option<String>,
    applied_version: i64,
    node_version: Option<String>,
    last_seen_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    stats: serde_json::Value,
    data_limit: Option<i64>,
    used_bytes: i64,
    reset_strategy: String,
    last_reset_at: DateTime<Utc>,
    dns_domain: Option<String>,
    /// ISO 3166 two-letter code, upper case.
    country: Option<String>,
}

const COLS: &str =
    "id, name, api_address, fingerprint, public_ipv4, public_ipv6, usage_coefficient, disabled,
    status, message, applied_version, node_version, last_seen_at, created_at, stats,
    data_limit, used_bytes, reset_strategy, last_reset_at, dns_domain, country";

async fn fetch(st: &AppState, id: i64) -> ApiResult<NodeOut> {
    Ok(
        sqlx::query_as(&format!("SELECT {COLS} FROM nodes WHERE id = $1"))
            .bind(id)
            .fetch_one(&st.db)
            .await?,
    )
}

/// Name and place of every node, for any admin choosing a user's servers.
#[derive(Serialize, sqlx::FromRow)]
pub struct NodeBrief {
    id: i64,
    name: String,
    country: Option<String>,
    disabled: bool,
}

pub async fn brief(State(st): State<AppState>, admin: AuthAdmin) -> ApiResult<Json<Vec<NodeBrief>>> {
    let rows: Vec<NodeBrief> =
        sqlx::query_as("SELECT id, name, country, disabled FROM nodes ORDER BY country NULLS LAST, name")
            .fetch_all(&st.db)
            .await?;
    let allowed = (!admin.is_sudo)
        .then_some(admin.limits.allowed_node_ids.as_ref())
        .flatten();
    Ok(Json(
        rows.into_iter()
            .filter(|n| allowed.is_none_or(|a| a.contains(&n.id)))
            .collect(),
    ))
}

pub async fn list(State(st): State<AppState>, admin: AuthAdmin) -> ApiResult<Json<Vec<NodeOut>>> {
    admin.require_sudo()?;
    Ok(Json(
        sqlx::query_as(&format!("SELECT {COLS} FROM nodes ORDER BY id"))
            .fetch_all(&st.db)
            .await?,
    ))
}

pub async fn get_one(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
) -> ApiResult<Json<NodeOut>> {
    admin.require_sudo()?;
    Ok(Json(fetch(&st, id).await?))
}

#[derive(Deserialize)]
pub struct NodeCreate {
    name: String,
    /// `host:port` of the node API (default port 62051).
    api_address: String,
    /// From `smartdns-node info`.
    secret: String,
    /// From `smartdns-node info`.
    fingerprint: String,
    public_ipv4: Option<String>,
    public_ipv6: Option<String>,
    usage_coefficient: Option<f64>,
    data_limit: Option<i64>,
    reset_strategy: Option<String>,
    dns_domain: Option<String>,
    country: Option<String>,
}

pub async fn create(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Json(b): Json<NodeCreate>,
) -> ApiResult<Json<NodeOut>> {
    admin.require_sudo()?;
    if b.name.trim().is_empty() {
        return Err(ApiError::bad("name is required"));
    }
    let api = api_address(&b.api_address)?;
    let fp = fingerprint(&b.fingerprint)?;
    let v4 = b.public_ipv4.as_deref().map(v4).transpose()?;
    let v6 = b.public_ipv6.as_deref().map(v6).transpose()?;
    let coef = coefficient(b.usage_coefficient.unwrap_or(1.0))?;
    let reset = reset_strategy(b.reset_strategy.as_deref().unwrap_or("no_reset"))?;
    let limit = data_limit(b.data_limit)?;
    let domain = b.dns_domain.as_deref().map(dns_domain).transpose()?.flatten();
    let cc = b.country.as_deref().map(country).transpose()?.flatten();
    if b.secret.trim().len() < 16 {
        return Err(ApiError::bad(
            "secret looks wrong; copy it from `smartdns-node info`",
        ));
    }
    let (id,): (i64,) = sqlx::query_as(
        "INSERT INTO nodes (name, api_address, secret, fingerprint, public_ipv4, public_ipv6, usage_coefficient,
                            data_limit, reset_strategy, dns_domain, country)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id",
    )
    .bind(b.name.trim())
    .bind(api)
    .bind(b.secret.trim())
    .bind(fp)
    .bind(v4)
    .bind(v6)
    .bind(coef)
    .bind(limit)
    .bind(reset)
    .bind(domain)
    .bind(cc)
    .fetch_one(&st.db)
    .await?;
    st.kick();
    Ok(Json(fetch(&st, id).await?))
}

#[derive(Deserialize)]
pub struct NodeModify {
    name: Option<String>,
    api_address: Option<String>,
    secret: Option<String>,
    fingerprint: Option<String>,
    #[serde(default, deserialize_with = "double")]
    public_ipv4: Option<Option<String>>,
    #[serde(default, deserialize_with = "double")]
    public_ipv6: Option<Option<String>>,
    usage_coefficient: Option<f64>,
    disabled: Option<bool>,
    #[serde(default, deserialize_with = "double")]
    data_limit: Option<Option<i64>>,
    reset_strategy: Option<String>,
    #[serde(default, deserialize_with = "double")]
    dns_domain: Option<Option<String>>,
    #[serde(default, deserialize_with = "double")]
    country: Option<Option<String>>,
}

pub async fn modify(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
    Json(b): Json<NodeModify>,
) -> ApiResult<Json<NodeOut>> {
    admin.require_sudo()?;
    let mut tx = st.db.begin().await?;
    #[allow(clippy::type_complexity)]
    let (mut name, mut api, mut secret, mut fp, mut ip4, mut ip6, mut coef, mut disabled): (
        String,
        String,
        String,
        String,
        Option<String>,
        Option<String>,
        f64,
        bool,
    ) = sqlx::query_as(
        "SELECT name, api_address, secret, fingerprint, public_ipv4, public_ipv6, usage_coefficient, disabled
         FROM nodes WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if let Some(v) = b.name {
        name = v.trim().to_string();
    }
    if let Some(v) = b.api_address {
        api = api_address(&v)?;
    }
    if let Some(v) = b.secret {
        secret = v.trim().to_string();
    }
    if let Some(v) = b.fingerprint {
        fp = fingerprint(&v)?;
    }
    if let Some(v) = b.public_ipv4 {
        ip4 = v.as_deref().map(v4).transpose()?;
    }
    if let Some(v) = b.public_ipv6 {
        ip6 = v.as_deref().map(v6).transpose()?;
    }
    if let Some(v) = b.usage_coefficient {
        coef = coefficient(v)?;
    }
    if let Some(v) = b.disabled {
        disabled = v;
    }
    if let Some(v) = b.data_limit {
        sqlx::query("UPDATE nodes SET data_limit = $2 WHERE id = $1")
            .bind(id)
            .bind(data_limit(v)?)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(v) = &b.reset_strategy {
        sqlx::query("UPDATE nodes SET reset_strategy = $2 WHERE id = $1")
            .bind(id)
            .bind(reset_strategy(v)?)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(v) = &b.country {
        sqlx::query("UPDATE nodes SET country = $2 WHERE id = $1")
            .bind(id)
            .bind(v.as_deref().map(country).transpose()?.flatten())
            .execute(&mut *tx)
            .await?;
    }
    if let Some(v) = &b.dns_domain {
        sqlx::query("UPDATE nodes SET dns_domain = $2 WHERE id = $1")
            .bind(id)
            .bind(v.as_deref().map(dns_domain).transpose()?.flatten())
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query(
        "UPDATE nodes SET name = $2, api_address = $3, secret = $4, fingerprint = $5, public_ipv4 = $6,
                          public_ipv6 = $7, usage_coefficient = $8, disabled = $9,
                          status = CASE WHEN $9 THEN 'disabled' WHEN status = 'disabled' THEN 'connecting' ELSE status END
         WHERE id = $1",
    )
    .bind(id)
    .bind(name)
    .bind(api)
    .bind(secret)
    .bind(fp)
    .bind(ip4)
    .bind(ip6)
    .bind(coef)
    .bind(disabled)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    st.kick();
    Ok(Json(fetch(&st, id).await?))
}

pub async fn remove(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
) -> ApiResult<Json<serde_json::Value>> {
    admin.require_sudo()?;
    let mut tx = st.db.begin().await?;
    let r = sqlx::query("DELETE FROM nodes WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    if r.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    // Server lists keep only nodes that exist; an emptied list stays empty
    // (no servers) rather than silently becoming "every server".
    for table in ["users", "user_templates"] {
        sqlx::query(&format!(
            "UPDATE {table} SET node_ids = array_remove(node_ids, $1) WHERE $1 = ANY(node_ids)"
        ))
        .bind(id)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    st.kick();
    Ok(Json(json!({ "detail": "deleted" })))
}

/// Drops the node's connection state and syncs it again now.
pub async fn reconnect(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
) -> ApiResult<Json<NodeOut>> {
    admin.require_sudo()?;
    fetch(&st, id).await?;
    st.control.reconnect(id);
    sqlx::query("UPDATE nodes SET fail_count = 0, ok_count = 0 WHERE id = $1")
        .bind(id)
        .execute(&st.db)
        .await?;
    st.kick();
    Ok(Json(fetch(&st, id).await?))
}

pub async fn reset_usage(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
) -> ApiResult<Json<NodeOut>> {
    admin.require_sudo()?;
    sqlx::query("UPDATE nodes SET used_bytes = 0, last_reset_at = now() WHERE id = $1")
        .bind(id)
        .execute(&st.db)
        .await?;
    st.kick();
    Ok(Json(fetch(&st, id).await?))
}

#[derive(Deserialize)]
pub struct LogsQuery {
    #[serde(default)]
    after: u64,
}

/// Recent log lines, fetched live from the node.
pub async fn logs(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
    axum::extract::Query(q): axum::extract::Query<LogsQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    admin.require_sudo()?;
    let (api, secret, fp): (String, String, String) =
        sqlx::query_as("SELECT api_address, secret, fingerprint FROM nodes WHERE id = $1")
            .bind(id)
            .fetch_one(&st.db)
            .await?;
    let client = crate::node_client::NodeClient::new(&api, &secret, &fp)
        .map_err(|e| ApiError::bad(format!("cannot reach the node: {e}")))?;
    match client.logs(q.after).await {
        Ok(lines) => Ok(Json(json!({ "lines": lines }))),
        Err(e) => Err(ApiError::Conflict(format!(
            "the node did not send its log: {}",
            e.root_cause()
        ))),
    }
}

#[derive(Deserialize)]
pub struct HistoryQuery {
    hours: Option<i32>,
}

type HistoryRow = (
    DateTime<Utc>,
    f32,
    f32,
    i64,
    i32,
    i32,
    Option<f32>,
    Option<i64>,
    Option<i64>,
);

/// Per-minute figures, averaged into at most ~240 points.
pub async fn history(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
    axum::extract::Query(q): axum::extract::Query<HistoryQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    admin.require_sudo()?;
    let hours = q.hours.unwrap_or(24).clamp(1, 24 * 90);
    let bucket = ((hours * 60) / 240).max(1);
    let rows: Vec<HistoryRow> = sqlx::query_as(
        "SELECT to_timestamp(floor(extract(epoch FROM at) / ($3 * 60)) * ($3 * 60)) AS t,
                avg(qps)::real, avg(cache_hit_rate)::real, max(refused)::bigint,
                max(relay_active)::int, avg(latency_ms)::int, avg(cpu)::real,
                avg(mem_used)::bigint, max(mem_total)::bigint
         FROM node_stats_history
         WHERE node_id = $1 AND at > now() - make_interval(hours => $2)
         GROUP BY t ORDER BY t",
    )
    .bind(id)
    .bind(hours)
    .bind(bucket)
    .fetch_all(&st.db)
    .await?;
    let points: Vec<_> = rows
        .into_iter()
        .map(|(at, qps, hit, refused, relay, latency, cpu, mem, mem_total)| {
            json!({ "at": at, "qps": qps, "cache_hit_rate": hit, "refused": refused,
                    "relay_active": relay, "latency_ms": latency, "cpu": cpu,
                    "mem_used": mem, "mem_total": mem_total })
        })
        .collect();
    Ok(Json(json!({ "hours": hours, "bucket_minutes": bucket, "points": points })))
}

fn data_limit(v: Option<i64>) -> Result<Option<i64>, ApiError> {
    if v.is_some_and(|v| v <= 0) {
        Err(ApiError::bad("data limit must be more than zero"))
    } else {
        Ok(v)
    }
}

fn reset_strategy(s: &str) -> Result<String, ApiError> {
    if super::users::RESET.contains(&s) {
        Ok(s.to_string())
    } else {
        Err(ApiError::bad(
            "reset_strategy must be no_reset, day, week, month or year",
        ))
    }
}

/// A two-letter country code; empty clears it.
fn country(s: &str) -> Result<Option<String>, ApiError> {
    let c = s.trim().to_ascii_uppercase();
    if c.is_empty() {
        return Ok(None);
    }
    if c.len() != 2 || !c.chars().all(|ch| ch.is_ascii_uppercase()) {
        return Err(ApiError::bad("country must be a two-letter code such as DE"));
    }
    Ok(Some(c))
}

/// A hostname for DNS over HTTPS/TLS; empty clears it.
fn dns_domain(s: &str) -> Result<Option<String>, ApiError> {
    let d = smartdns_shared::normalize_domain(s);
    if d.is_empty() {
        return Ok(None);
    }
    super::canonical_domain(&d)
        .map(Some)
        .map_err(|_| ApiError::bad(format!("{s} is not a valid hostname")))
}

fn api_address(s: &str) -> Result<String, ApiError> {
    let s = s
        .trim()
        .trim_start_matches("https://")
        .trim_end_matches('/');
    if s.is_empty() || s.contains('/') {
        return Err(ApiError::bad("api_address must be host or host:port"));
    }
    // A bare host or IPv4 gets the default port; bracketed IPv6 must carry its own.
    let has_port = s.rsplit_once(':').is_some_and(|(h, p)| {
        !h.is_empty() && p.parse::<u16>().is_ok() && (!h.contains(':') || h.ends_with(']'))
    });
    Ok(if has_port {
        s.to_string()
    } else {
        format!("{s}:{}", smartdns_shared::DEFAULT_NODE_API_PORT)
    })
}

fn fingerprint(s: &str) -> Result<String, ApiError> {
    let f = s.trim().replace(':', "").to_ascii_lowercase();
    if f.len() == 64 && f.bytes().all(|c| c.is_ascii_hexdigit()) {
        Ok(f)
    } else {
        Err(ApiError::bad(
            "fingerprint must be the 64-character hex SHA-256 from `smartdns-node info`",
        ))
    }
}

fn v4(s: &str) -> Result<String, ApiError> {
    s.trim()
        .parse::<Ipv4Addr>()
        .map(|a| a.to_string())
        .map_err(|_| ApiError::bad("public_ipv4 is not an IPv4 address"))
}

fn v6(s: &str) -> Result<String, ApiError> {
    s.trim()
        .parse::<Ipv6Addr>()
        .map(|a| a.to_string())
        .map_err(|_| ApiError::bad("public_ipv6 is not an IPv6 address"))
}

fn coefficient(v: f64) -> Result<f64, ApiError> {
    if v.is_finite() && (0.0..=100.0).contains(&v) {
        Ok(v)
    } else {
        Err(ApiError::bad("usage_coefficient must be 0-100"))
    }
}
