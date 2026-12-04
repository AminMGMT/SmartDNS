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

#[derive(Serialize)]
pub struct NodeInfo {
    name: String,
    ipv4: Option<String>,
    ipv6: Option<String>,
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
);

async fn find(st: &AppState, token: &str) -> ApiResult<PortalRow> {
    sqlx::query_as(
        "SELECT id, username, status, used_bytes, data_limit, expire_at, reset_strategy, device_limit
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
    let (id, username, status, used_bytes, data_limit, expire_at, reset_strategy, device_limit) =
        find(&st, &token).await?;
    let ips: Vec<String> =
        sqlx::query_scalar("SELECT ip FROM user_ips WHERE user_id = $1 ORDER BY created_at")
            .bind(id)
            .fetch_all(&st.db)
            .await?;
    let servers: Vec<(String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT name, public_ipv4, public_ipv6 FROM nodes WHERE NOT disabled ORDER BY id",
    )
    .fetch_all(&st.db)
    .await?;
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
        servers: servers
            .into_iter()
            .map(|(name, ipv4, ipv6)| NodeInfo { name, ipv4, ipv6 })
            .collect(),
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
    let (id, .., device_limit) = find(&st, &token).await?;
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
            let excess = (current.len() + 1).saturating_sub(limit as usize);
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
