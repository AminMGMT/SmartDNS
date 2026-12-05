//! User templates: a named plan (data, duration, devices, profile) that new
//! users, bulk creation and next plans start from.

use axum::Json;
use axum::extract::{Path, State};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::users::RESET;
use crate::AppState;
use crate::auth::AuthAdmin;
use crate::error::{ApiError, ApiResult};

#[derive(Serialize, sqlx::FromRow, Clone)]
pub struct Template {
    pub id: i64,
    pub name: String,
    pub data_limit: Option<i64>,
    pub duration_days: Option<i32>,
    pub start_on_first_use: bool,
    pub reset_strategy: String,
    pub device_limit: Option<i32>,
    pub profile_id: Option<i64>,
    /// Servers for users on this plan; `None` keeps every server.
    pub node_ids: Option<Vec<i64>>,
    pub username_prefix: String,
    pub username_suffix: String,
    pub disabled: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Serialize)]
pub struct TemplateOut {
    #[serde(flatten)]
    t: Template,
    users_created: i64,
}

const COLS: &str = "id, name, data_limit, duration_days, start_on_first_use, reset_strategy, device_limit,
    profile_id, node_ids, username_prefix, username_suffix, disabled, created_at";

pub async fn load(st: &AppState, id: i64) -> ApiResult<Template> {
    sqlx::query_as(&format!("SELECT {COLS} FROM user_templates WHERE id = $1"))
        .bind(id)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| ApiError::bad("that template does not exist"))
}

/// Templates an admin may use: all for sudo, the role's allowed list otherwise.
fn visible(admin: &AuthAdmin, t: &Template) -> bool {
    admin.is_sudo
        || (!t.disabled
            && admin
                .limits
                .allowed_template_ids
                .as_ref()
                .is_none_or(|ids| ids.contains(&t.id)))
}

/// Loads a template for creating users, checking the admin may use it.
pub async fn usable(st: &AppState, admin: &AuthAdmin, id: i64) -> ApiResult<Template> {
    let t = load(st, id).await?;
    if !admin.is_sudo && !(admin.can("templates.view") && visible(admin, &t)) {
        return Err(ApiError::bad("you cannot use this template"));
    }
    if t.disabled {
        return Err(ApiError::bad("this template is turned off"));
    }
    Ok(t)
}

pub async fn list(
    State(st): State<AppState>,
    admin: AuthAdmin,
) -> ApiResult<Json<Vec<TemplateOut>>> {
    if !admin.can("templates.view") {
        return Ok(Json(Vec::new()));
    }
    let rows: Vec<Template> =
        sqlx::query_as(&format!("SELECT {COLS} FROM user_templates ORDER BY name"))
            .fetch_all(&st.db)
            .await?;
    let counts: Vec<(i64, i64)> = sqlx::query_as(
        "SELECT template_id, count(*) FROM users
         WHERE template_id IS NOT NULL AND ($1::bigint IS NULL OR admin_id = $1)
         GROUP BY template_id",
    )
    .bind(admin.owner_scope())
    .fetch_all(&st.db)
    .await?;
    let counts: std::collections::HashMap<i64, i64> = counts.into_iter().collect();
    let out = rows
        .into_iter()
        .filter(|t| visible(&admin, t))
        .map(|t| TemplateOut {
            users_created: counts.get(&t.id).copied().unwrap_or(0),
            t,
        })
        .collect();
    Ok(Json(out))
}

#[derive(Deserialize)]
pub struct TemplateIn {
    name: String,
    data_limit: Option<i64>,
    duration_days: Option<i32>,
    #[serde(default)]
    start_on_first_use: bool,
    #[serde(default = "no_reset")]
    reset_strategy: String,
    device_limit: Option<i32>,
    profile_id: Option<i64>,
    node_ids: Option<Vec<i64>>,
    #[serde(default)]
    username_prefix: String,
    #[serde(default)]
    username_suffix: String,
    #[serde(default)]
    disabled: bool,
}

fn no_reset() -> String {
    "no_reset".into()
}

fn check(b: &TemplateIn) -> ApiResult<()> {
    let name = b.name.trim();
    if name.is_empty() || name.len() > 64 {
        return Err(ApiError::bad("name must be 1-64 characters"));
    }
    if !RESET.contains(&b.reset_strategy.as_str()) {
        return Err(ApiError::bad(
            "reset_strategy must be no_reset, day, week, month or year",
        ));
    }
    if b.data_limit.is_some_and(|v| v <= 0) {
        return Err(ApiError::bad("data limit must be more than zero"));
    }
    if b.duration_days.is_some_and(|v| !(1..=3650).contains(&v)) {
        return Err(ApiError::bad("duration must be 1-3650 days"));
    }
    if b.start_on_first_use && b.duration_days.is_none() {
        return Err(ApiError::bad("starting on first use needs a duration"));
    }
    if b.device_limit.is_some_and(|v| v < 0) {
        return Err(ApiError::bad("device limit cannot be negative"));
    }
    let ok = |s: &str| {
        s.len() <= 24
            && s
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '@'))
    };
    if !ok(&b.username_prefix) || !ok(&b.username_suffix) {
        return Err(ApiError::bad(
            "prefix and suffix may use up to 24 of a-z, 0-9, _ - . @",
        ));
    }
    Ok(())
}

async fn write(st: &AppState, id: Option<i64>, b: &TemplateIn) -> ApiResult<i64> {
    check(b)?;
    let nodes = super::users::check_nodes(st, b.node_ids.clone()).await?;
    let q = match id {
        None => {
            "INSERT INTO user_templates (name, data_limit, duration_days, start_on_first_use, reset_strategy,
                 device_limit, profile_id, username_prefix, username_suffix, disabled, node_ids)
             VALUES ($2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id"
        }
        Some(_) => {
            "UPDATE user_templates SET name = $2, data_limit = $3, duration_days = $4, start_on_first_use = $5,
                 reset_strategy = $6, device_limit = $7, profile_id = $8, username_prefix = $9,
                 username_suffix = $10, disabled = $11, node_ids = $12
             WHERE id = $1 RETURNING id"
        }
    };
    let (id,): (i64,) = sqlx::query_as(q)
        .bind(id.unwrap_or(0))
        .bind(b.name.trim())
        .bind(b.data_limit)
        .bind(b.duration_days)
        .bind(b.start_on_first_use)
        .bind(&b.reset_strategy)
        .bind(b.device_limit)
        .bind(b.profile_id)
        .bind(&b.username_prefix)
        .bind(&b.username_suffix)
        .bind(b.disabled)
        .bind(&nodes)
        .fetch_one(&st.db)
        .await?;
    Ok(id)
}

pub async fn create(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Json(b): Json<TemplateIn>,
) -> ApiResult<Json<Template>> {
    admin.require_sudo()?;
    let id = write(&st, None, &b).await?;
    Ok(Json(load(&st, id).await?))
}

pub async fn modify(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
    Json(b): Json<TemplateIn>,
) -> ApiResult<Json<Template>> {
    admin.require_sudo()?;
    write(&st, Some(id), &b).await?;
    Ok(Json(load(&st, id).await?))
}

pub async fn remove(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
) -> ApiResult<Json<serde_json::Value>> {
    admin.require_sudo()?;
    let r = sqlx::query("DELETE FROM user_templates WHERE id = $1")
        .bind(id)
        .execute(&st.db)
        .await?;
    if r.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(Json(json!({ "detail": "deleted" })))
}
