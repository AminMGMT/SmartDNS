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
}

const COLS: &str =
    "id, name, api_address, fingerprint, public_ipv4, public_ipv6, usage_coefficient, disabled,
    status, message, applied_version, node_version, last_seen_at, created_at";

async fn fetch(st: &AppState, id: i64) -> ApiResult<NodeOut> {
    Ok(
        sqlx::query_as(&format!("SELECT {COLS} FROM nodes WHERE id = $1"))
            .bind(id)
            .fetch_one(&st.db)
            .await?,
    )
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
    if b.secret.trim().len() < 16 {
        return Err(ApiError::bad(
            "secret looks wrong; copy it from `smartdns-node info`",
        ));
    }
    let (id,): (i64,) = sqlx::query_as(
        "INSERT INTO nodes (name, api_address, secret, fingerprint, public_ipv4, public_ipv6, usage_coefficient)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
    )
    .bind(b.name.trim())
    .bind(api)
    .bind(b.secret.trim())
    .bind(fp)
    .bind(v4)
    .bind(v6)
    .bind(coef)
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
    let r = sqlx::query("DELETE FROM nodes WHERE id = $1")
        .bind(id)
        .execute(&st.db)
        .await?;
    if r.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(Json(json!({ "detail": "deleted" })))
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
