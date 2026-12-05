//! API keys: long-lived bearer tokens for scripts, acting as the admin who
//! created them. Only the hash is stored; the key is shown once.

use axum::Json;
use axum::extract::{Path, State};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::random_token;
use crate::AppState;
use crate::auth::{API_KEY_PREFIX, AuthAdmin, sha256_hex};
use crate::error::{ApiError, ApiResult};

#[derive(Serialize, sqlx::FromRow)]
pub struct KeyOut {
    id: i64,
    admin_id: i64,
    admin_username: String,
    name: String,
    prefix: String,
    expires_at: Option<DateTime<Utc>>,
    last_used_at: Option<DateTime<Utc>>,
    revoked: bool,
    created_at: DateTime<Utc>,
}

const SELECT: &str = "SELECT k.id, k.admin_id, a.username AS admin_username, k.name, k.prefix, k.expires_at,
        k.last_used_at, k.revoked, k.created_at
    FROM api_keys k JOIN admins a ON a.id = k.admin_id";

/// Your own keys; sudo admins see everyone's.
pub async fn list(State(st): State<AppState>, a: AuthAdmin) -> ApiResult<Json<Vec<KeyOut>>> {
    Ok(Json(
        sqlx::query_as(&format!(
            "{SELECT} WHERE ($1::bigint IS NULL OR k.admin_id = $1) ORDER BY k.revoked, k.id DESC"
        ))
        .bind(a.owner_scope())
        .fetch_all(&st.db)
        .await?,
    ))
}

#[derive(Deserialize)]
pub struct KeyIn {
    name: String,
    /// `None`: never expires.
    expires_in_days: Option<i32>,
}

pub async fn create(
    State(st): State<AppState>,
    a: AuthAdmin,
    Json(b): Json<KeyIn>,
) -> ApiResult<Json<serde_json::Value>> {
    a.require("api_keys")?;
    if a.via_api_key {
        return Err(ApiError::bad("sign in with your password to create keys"));
    }
    let name = b.name.trim();
    if name.is_empty() || name.len() > 48 {
        return Err(ApiError::bad("name must be 1-48 characters"));
    }
    if b.expires_in_days.is_some_and(|d| !(1..=3650).contains(&d)) {
        return Err(ApiError::bad("keys can last 1-3650 days"));
    }
    let key = format!("{API_KEY_PREFIX}{}", random_token(24));
    let (id,): (i64,) = sqlx::query_as(
        "INSERT INTO api_keys (admin_id, name, prefix, key_hash, expires_at) VALUES ($1, $2, $3, $4, $5) RETURNING id",
    )
    .bind(a.id)
    .bind(name)
    .bind(&key[..API_KEY_PREFIX.len() + 6])
    .bind(sha256_hex(&key))
    .bind(b.expires_in_days.map(|d| Utc::now() + Duration::days(d as i64)))
    .fetch_one(&st.db)
    .await?;
    let out: KeyOut = sqlx::query_as(&format!("{SELECT} WHERE k.id = $1"))
        .bind(id)
        .fetch_one(&st.db)
        .await?;
    Ok(Json(json!({ "key": key, "api_key": out })))
}

pub async fn revoke(
    State(st): State<AppState>,
    a: AuthAdmin,
    Path(id): Path<i64>,
) -> ApiResult<Json<serde_json::Value>> {
    let r = sqlx::query(
        "UPDATE api_keys SET revoked = true WHERE id = $1 AND ($2::bigint IS NULL OR admin_id = $2)",
    )
    .bind(id)
    .bind(a.owner_scope())
    .execute(&st.db)
    .await?;
    if r.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(Json(json!({ "detail": "revoked" })))
}
