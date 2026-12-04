use axum::Json;
use axum::extract::{Path, State};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::{double, validate_name};
use crate::AppState;
use crate::auth::{self, AuthAdmin};
use crate::error::{ApiError, ApiResult};

#[derive(Deserialize)]
pub struct Login {
    username: String,
    password: String,
}

pub async fn login(
    State(st): State<AppState>,
    Json(b): Json<Login>,
) -> ApiResult<Json<serde_json::Value>> {
    let row: Option<(i64, String, bool)> =
        sqlx::query_as("SELECT id, password_hash, disabled FROM admins WHERE username = $1")
            .bind(&b.username)
            .fetch_optional(&st.db)
            .await?;
    match row {
        Some((id, hash, false)) if auth::verify_password(&b.password, &hash) => {
            let token = auth::issue_token(&st.jwt, id, &b.username)?;
            Ok(Json(
                json!({ "access_token": token, "token_type": "bearer" }),
            ))
        }
        _ => Err(ApiError::Unauthorized),
    }
}

#[derive(Serialize, sqlx::FromRow)]
pub struct AdminOut {
    id: i64,
    username: String,
    is_sudo: bool,
    disabled: bool,
    max_users: Option<i32>,
    max_data_bytes: Option<i64>,
    users_count: i64,
    used_bytes: i64,
    created_at: DateTime<Utc>,
}

const SELECT: &str = "SELECT a.id, a.username, a.is_sudo, a.disabled, a.max_users, a.max_data_bytes, a.created_at,
        (SELECT count(*) FROM users u WHERE u.admin_id = a.id) AS users_count,
        (SELECT COALESCE(sum(u.lifetime_used_bytes), 0)::bigint FROM users u WHERE u.admin_id = a.id) AS used_bytes
    FROM admins a";

pub async fn me(State(st): State<AppState>, admin: AuthAdmin) -> ApiResult<Json<AdminOut>> {
    Ok(Json(
        sqlx::query_as(&format!("{SELECT} WHERE a.id = $1"))
            .bind(admin.id)
            .fetch_one(&st.db)
            .await?,
    ))
}

pub async fn list(State(st): State<AppState>, admin: AuthAdmin) -> ApiResult<Json<Vec<AdminOut>>> {
    admin.require_sudo()?;
    Ok(Json(
        sqlx::query_as(&format!("{SELECT} ORDER BY a.id"))
            .fetch_all(&st.db)
            .await?,
    ))
}

pub async fn get_one(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
) -> ApiResult<Json<AdminOut>> {
    admin.require_sudo()?;
    Ok(Json(
        sqlx::query_as(&format!("{SELECT} WHERE a.id = $1"))
            .bind(id)
            .fetch_one(&st.db)
            .await?,
    ))
}

#[derive(Deserialize)]
pub struct AdminCreate {
    username: String,
    password: String,
    #[serde(default)]
    is_sudo: bool,
    max_users: Option<i32>,
    max_data_bytes: Option<i64>,
}

pub async fn create(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Json(b): Json<AdminCreate>,
) -> ApiResult<Json<AdminOut>> {
    admin.require_sudo()?;
    validate_name(&b.username, "username")?;
    check_password(&b.password)?;
    let hash = auth::hash_password(&b.password)?;
    let (id,): (i64,) = sqlx::query_as(
        "INSERT INTO admins (username, password_hash, is_sudo, max_users, max_data_bytes)
         VALUES ($1, $2, $3, $4, $5) RETURNING id",
    )
    .bind(&b.username)
    .bind(hash)
    .bind(b.is_sudo)
    .bind(b.max_users)
    .bind(b.max_data_bytes)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(
        sqlx::query_as(&format!("{SELECT} WHERE a.id = $1"))
            .bind(id)
            .fetch_one(&st.db)
            .await?,
    ))
}

#[derive(Deserialize)]
pub struct AdminModify {
    password: Option<String>,
    is_sudo: Option<bool>,
    disabled: Option<bool>,
    #[serde(default, deserialize_with = "double")]
    max_users: Option<Option<i32>>,
    #[serde(default, deserialize_with = "double")]
    max_data_bytes: Option<Option<i64>>,
}

pub async fn modify(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
    Json(b): Json<AdminModify>,
) -> ApiResult<Json<AdminOut>> {
    admin.require_sudo()?;
    if id == admin.id && (b.disabled == Some(true) || b.is_sudo == Some(false)) {
        return Err(ApiError::bad("you cannot disable or demote yourself"));
    }
    let mut tx = st.db.begin().await?;
    let (mut is_sudo, mut disabled, mut max_users, mut max_data): (
        bool,
        bool,
        Option<i32>,
        Option<i64>,
    ) = sqlx::query_as(
        "SELECT is_sudo, disabled, max_users, max_data_bytes FROM admins WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if let Some(v) = b.is_sudo {
        is_sudo = v;
    }
    if let Some(v) = b.disabled {
        disabled = v;
    }
    if let Some(v) = b.max_users {
        max_users = v;
    }
    if let Some(v) = b.max_data_bytes {
        max_data = v;
    }
    sqlx::query("UPDATE admins SET is_sudo = $2, disabled = $3, max_users = $4, max_data_bytes = $5 WHERE id = $1")
        .bind(id)
        .bind(is_sudo)
        .bind(disabled)
        .bind(max_users)
        .bind(max_data)
        .execute(&mut *tx)
        .await?;
    if let Some(pw) = &b.password {
        check_password(pw)?;
        sqlx::query("UPDATE admins SET password_hash = $2 WHERE id = $1")
            .bind(id)
            .bind(auth::hash_password(pw)?)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    st.kick();
    Ok(Json(
        sqlx::query_as(&format!("{SELECT} WHERE a.id = $1"))
            .bind(id)
            .fetch_one(&st.db)
            .await?,
    ))
}

pub async fn remove(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
) -> ApiResult<Json<serde_json::Value>> {
    admin.require_sudo()?;
    if id == admin.id {
        return Err(ApiError::bad("you cannot delete yourself"));
    }
    let r = sqlx::query("DELETE FROM admins WHERE id = $1")
        .bind(id)
        .execute(&st.db)
        .await?;
    if r.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    st.kick();
    Ok(Json(json!({ "detail": "deleted" })))
}

fn check_password(pw: &str) -> Result<(), ApiError> {
    if pw.len() < 8 {
        Err(ApiError::bad("password must be at least 8 characters"))
    } else {
        Ok(())
    }
}
