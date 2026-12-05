//! Admin roles: which actions a reseller may take and what they may give users.

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, State};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::types::Json as SqlJson;

use crate::AppState;
use crate::auth::{AuthAdmin, PERMISSIONS, RoleLimits, default_permission};
use crate::error::{ApiError, ApiResult};

#[derive(Serialize, sqlx::FromRow)]
pub struct RoleOut {
    id: i64,
    name: String,
    description: String,
    permissions: SqlJson<HashMap<String, bool>>,
    limits: SqlJson<RoleLimits>,
    created_at: DateTime<Utc>,
    admins: i64,
}

const SELECT: &str = "SELECT r.id, r.name, r.description, r.permissions, r.limits, r.created_at,
        (SELECT count(*) FROM admins a WHERE a.role_id = r.id) AS admins
    FROM admin_roles r";

/// The permission keys and their labels, with the default for admins without a role.
pub async fn catalog(_a: AuthAdmin) -> Json<serde_json::Value> {
    Json(json!(
        PERMISSIONS
            .iter()
            .map(|(k, label)| json!({ "key": k, "label": label, "default": default_permission(k) }))
            .collect::<Vec<_>>()
    ))
}

pub async fn list(State(st): State<AppState>, a: AuthAdmin) -> ApiResult<Json<Vec<RoleOut>>> {
    a.require_sudo()?;
    Ok(Json(
        sqlx::query_as(&format!("{SELECT} ORDER BY r.name"))
            .fetch_all(&st.db)
            .await?,
    ))
}

#[derive(Deserialize)]
pub struct RoleIn {
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    permissions: HashMap<String, bool>,
    #[serde(default)]
    limits: RoleLimits,
}

fn check(b: &mut RoleIn) -> ApiResult<()> {
    b.name = b.name.trim().to_string();
    if b.name.is_empty() || b.name.len() > 48 {
        return Err(ApiError::bad("name must be 1-48 characters"));
    }
    if b.description.len() > 200 {
        return Err(ApiError::bad("description can be at most 200 characters"));
    }
    b.permissions
        .retain(|k, _| PERMISSIONS.iter().any(|(p, _)| p == k));
    let l = &b.limits;
    let pair = |lo: Option<i64>, hi: Option<i64>| lo.zip(hi).is_none_or(|(a, b)| a <= b);
    if !pair(l.data_limit_min, l.data_limit_max)
        || !pair(
            l.expire_days_min.map(i64::from),
            l.expire_days_max.map(i64::from),
        )
    {
        return Err(ApiError::bad("a minimum is larger than its maximum"));
    }
    if [l.data_limit_min, l.data_limit_max]
        .iter()
        .flatten()
        .any(|v| *v <= 0)
        || [l.expire_days_min, l.expire_days_max, l.device_limit_max]
            .iter()
            .flatten()
            .any(|v| *v < 0)
    {
        return Err(ApiError::bad("limits must be positive"));
    }
    Ok(())
}

async fn fetch(st: &AppState, id: i64) -> ApiResult<RoleOut> {
    Ok(sqlx::query_as(&format!("{SELECT} WHERE r.id = $1"))
        .bind(id)
        .fetch_one(&st.db)
        .await?)
}

pub async fn create(
    State(st): State<AppState>,
    a: AuthAdmin,
    Json(mut b): Json<RoleIn>,
) -> ApiResult<Json<RoleOut>> {
    a.require_sudo()?;
    check(&mut b)?;
    let (id,): (i64,) = sqlx::query_as(
        "INSERT INTO admin_roles (name, description, permissions, limits) VALUES ($1, $2, $3, $4) RETURNING id",
    )
    .bind(&b.name)
    .bind(&b.description)
    .bind(SqlJson(&b.permissions))
    .bind(SqlJson(&b.limits))
    .fetch_one(&st.db)
    .await?;
    Ok(Json(fetch(&st, id).await?))
}

pub async fn modify(
    State(st): State<AppState>,
    a: AuthAdmin,
    Path(id): Path<i64>,
    Json(mut b): Json<RoleIn>,
) -> ApiResult<Json<RoleOut>> {
    a.require_sudo()?;
    check(&mut b)?;
    let r = sqlx::query(
        "UPDATE admin_roles SET name = $2, description = $3, permissions = $4, limits = $5 WHERE id = $1",
    )
    .bind(id)
    .bind(&b.name)
    .bind(&b.description)
    .bind(SqlJson(&b.permissions))
    .bind(SqlJson(&b.limits))
    .execute(&st.db)
    .await?;
    if r.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(Json(fetch(&st, id).await?))
}

pub async fn remove(
    State(st): State<AppState>,
    a: AuthAdmin,
    Path(id): Path<i64>,
) -> ApiResult<Json<serde_json::Value>> {
    a.require_sudo()?;
    let r = sqlx::query("DELETE FROM admin_roles WHERE id = $1")
        .bind(id)
        .execute(&st.db)
        .await?;
    if r.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(Json(json!({ "detail": "deleted" })))
}
