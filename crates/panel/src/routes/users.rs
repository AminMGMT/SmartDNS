use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, Query, State};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{Postgres, Transaction};

use super::{canonical_ip, double, random_token, validate_name};
use crate::AppState;
use crate::auth::AuthAdmin;
use crate::error::{ApiError, ApiResult};

#[derive(Serialize, sqlx::FromRow, Clone)]
pub struct UserRow {
    pub id: i64,
    pub username: String,
    pub admin_id: Option<i64>,
    pub profile_id: Option<i64>,
    pub status: String,
    pub data_limit: Option<i64>,
    pub used_bytes: i64,
    pub lifetime_used_bytes: i64,
    pub expire_at: Option<DateTime<Utc>>,
    pub on_hold_duration_secs: Option<i64>,
    pub reset_strategy: String,
    pub last_reset_at: DateTime<Utc>,
    pub device_limit: Option<i32>,
    pub sub_token: String,
    pub dns_token: String,
    pub note: String,
    pub online_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Serialize)]
pub struct UserOut {
    #[serde(flatten)]
    user: UserRow,
    ips: Vec<String>,
    subscription_url: String,
}

const COLS: &str = "id, username, admin_id, profile_id, status, data_limit, used_bytes, lifetime_used_bytes,
    expire_at, on_hold_duration_secs, reset_strategy, last_reset_at, device_limit, sub_token, dns_token, note,
    online_at, created_at";

async fn with_ips(st: &AppState, rows: Vec<UserRow>) -> ApiResult<Vec<UserOut>> {
    let ids: Vec<i64> = rows.iter().map(|u| u.id).collect();
    let ips: Vec<(i64, String)> = sqlx::query_as(
        "SELECT user_id, ip FROM user_ips WHERE user_id = ANY($1) ORDER BY created_at",
    )
    .bind(&ids)
    .fetch_all(&st.db)
    .await?;
    let mut map: HashMap<i64, Vec<String>> = HashMap::new();
    for (u, ip) in ips {
        map.entry(u).or_default().push(ip);
    }
    Ok(rows
        .into_iter()
        .map(|u| UserOut {
            ips: map.remove(&u.id).unwrap_or_default(),
            subscription_url: format!("{}/sub/{}", st.public_url, u.sub_token),
            user: u,
        })
        .collect())
}

async fn one(st: &AppState, admin: &AuthAdmin, id: i64) -> ApiResult<UserRow> {
    let u: UserRow = sqlx::query_as(&format!("SELECT {COLS} FROM users WHERE id = $1"))
        .bind(id)
        .fetch_one(&st.db)
        .await?;
    if !admin.is_sudo && u.admin_id != Some(admin.id) {
        return Err(ApiError::NotFound);
    }
    Ok(u)
}

async fn out(st: &AppState, u: UserRow) -> ApiResult<Json<UserOut>> {
    Ok(Json(with_ips(st, vec![u]).await?.remove(0)))
}

#[derive(Deserialize)]
pub struct ListQuery {
    search: Option<String>,
    status: Option<String>,
    #[serde(default)]
    offset: i64,
    limit: Option<i64>,
}

pub async fn list(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Query(q): Query<ListQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    let owner = (!admin.is_sudo).then_some(admin.id);
    let limit = q.limit.unwrap_or(100).clamp(1, 1000);
    let filter = "WHERE ($1::bigint IS NULL OR admin_id = $1)
          AND ($2::text IS NULL OR username ILIKE '%' || $2 || '%' OR note ILIKE '%' || $2 || '%')
          AND ($3::text IS NULL OR status = $3)";
    let rows: Vec<UserRow> = sqlx::query_as(&format!(
        "SELECT {COLS} FROM users {filter} ORDER BY id DESC OFFSET $4 LIMIT $5"
    ))
    .bind(owner)
    .bind(&q.search)
    .bind(&q.status)
    .bind(q.offset.max(0))
    .bind(limit)
    .fetch_all(&st.db)
    .await?;
    let (total,): (i64,) = sqlx::query_as(&format!("SELECT count(*) FROM users {filter}"))
        .bind(owner)
        .bind(&q.search)
        .bind(&q.status)
        .fetch_one(&st.db)
        .await?;
    Ok(Json(
        json!({ "users": with_ips(&st, rows).await?, "total": total }),
    ))
}

pub async fn get_one(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
) -> ApiResult<Json<UserOut>> {
    let u = one(&st, &admin, id).await?;
    out(&st, u).await
}

const SETTABLE_STATUS: &[&str] = &["active", "disabled", "on_hold"];
const RESET: &[&str] = &["no_reset", "day", "week", "month", "year"];

#[derive(Deserialize)]
pub struct UserCreate {
    username: String,
    profile_id: Option<i64>,
    status: Option<String>,
    data_limit: Option<i64>,
    expire_at: Option<DateTime<Utc>>,
    on_hold_duration_secs: Option<i64>,
    reset_strategy: Option<String>,
    device_limit: Option<i32>,
    #[serde(default)]
    note: String,
    #[serde(default)]
    ips: Vec<String>,
}

pub async fn create(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Json(b): Json<UserCreate>,
) -> ApiResult<Json<UserOut>> {
    validate_name(&b.username, "username")?;
    let status = b.status.unwrap_or_else(|| "active".into());
    if !SETTABLE_STATUS.contains(&status.as_str()) {
        return Err(ApiError::bad("status must be active, disabled or on_hold"));
    }
    if status == "on_hold" && b.on_hold_duration_secs.is_none() {
        return Err(ApiError::bad("on_hold needs on_hold_duration_secs"));
    }
    let reset = b.reset_strategy.unwrap_or_else(|| "no_reset".into());
    if !RESET.contains(&reset.as_str()) {
        return Err(ApiError::bad(
            "reset_strategy must be no_reset, day, week, month or year",
        ));
    }
    check_limits(b.data_limit, b.device_limit)?;
    let ips: Vec<String> = b
        .ips
        .iter()
        .map(|s| canonical_ip(s))
        .collect::<Result<_, _>>()?;
    if let Some(l) = b.device_limit
        && ips.len() > l as usize
    {
        return Err(ApiError::bad("more addresses than the device limit"));
    }

    let mut tx = st.db.begin().await?;
    if !admin.is_sudo {
        let (max, count): (Option<i32>, i64) = sqlx::query_as(
            "SELECT a.max_users, (SELECT count(*) FROM users WHERE admin_id = a.id) FROM admins a WHERE a.id = $1 FOR UPDATE",
        )
        .bind(admin.id)
        .fetch_one(&mut *tx)
        .await?;
        if max.is_some_and(|m| count >= m as i64) {
            return Err(ApiError::Forbidden);
        }
    }
    let (id,): (i64,) = sqlx::query_as(
        "INSERT INTO users (username, admin_id, profile_id, status, data_limit, expire_at, on_hold_duration_secs,
                            reset_strategy, device_limit, note, sub_token, dns_token)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id",
    )
    .bind(&b.username)
    .bind(admin.id)
    .bind(b.profile_id)
    .bind(&status)
    .bind(b.data_limit)
    .bind(b.expire_at)
    .bind(b.on_hold_duration_secs)
    .bind(&reset)
    .bind(b.device_limit)
    .bind(&b.note)
    .bind(random_token(16))
    .bind(random_token(12))
    .fetch_one(&mut *tx)
    .await?;
    for ip in &ips {
        insert_ip(&mut tx, id, ip).await?;
    }
    tx.commit().await?;
    st.kick();
    let u = one(&st, &admin, id).await?;
    out(&st, u).await
}

#[derive(Deserialize)]
pub struct UserModify {
    status: Option<String>,
    #[serde(default, deserialize_with = "double")]
    profile_id: Option<Option<i64>>,
    #[serde(default, deserialize_with = "double")]
    data_limit: Option<Option<i64>>,
    #[serde(default, deserialize_with = "double")]
    expire_at: Option<Option<DateTime<Utc>>>,
    #[serde(default, deserialize_with = "double")]
    on_hold_duration_secs: Option<Option<i64>>,
    reset_strategy: Option<String>,
    #[serde(default, deserialize_with = "double")]
    device_limit: Option<Option<i32>>,
    note: Option<String>,
}

pub async fn modify(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
    Json(b): Json<UserModify>,
) -> ApiResult<Json<UserOut>> {
    let mut u = one(&st, &admin, id).await?;
    if let Some(s) = b.status {
        if !SETTABLE_STATUS.contains(&s.as_str()) {
            return Err(ApiError::bad("status must be active, disabled or on_hold"));
        }
        u.status = s;
    }
    if let Some(v) = b.profile_id {
        u.profile_id = v;
    }
    if let Some(v) = b.data_limit {
        u.data_limit = v;
    }
    if let Some(v) = b.expire_at {
        u.expire_at = v;
    }
    if let Some(v) = b.on_hold_duration_secs {
        u.on_hold_duration_secs = v;
    }
    if let Some(v) = b.reset_strategy {
        if !RESET.contains(&v.as_str()) {
            return Err(ApiError::bad(
                "reset_strategy must be no_reset, day, week, month or year",
            ));
        }
        u.reset_strategy = v;
    }
    if let Some(v) = b.device_limit {
        u.device_limit = v;
    }
    if let Some(v) = b.note {
        u.note = v;
    }
    if u.status == "on_hold" && u.on_hold_duration_secs.is_none() {
        return Err(ApiError::bad("on_hold needs on_hold_duration_secs"));
    }
    check_limits(u.data_limit, u.device_limit)?;
    sqlx::query(
        "UPDATE users SET status = $2, profile_id = $3, data_limit = $4, expire_at = $5, on_hold_duration_secs = $6,
                          reset_strategy = $7, device_limit = $8, note = $9
         WHERE id = $1",
    )
    .bind(id)
    .bind(&u.status)
    .bind(u.profile_id)
    .bind(u.data_limit)
    .bind(u.expire_at)
    .bind(u.on_hold_duration_secs)
    .bind(&u.reset_strategy)
    .bind(u.device_limit)
    .bind(&u.note)
    .execute(&st.db)
    .await?;
    // Limited/expired users whose limits were raised come back on the next evaluation.
    crate::sync::evaluate_statuses(&st.db).await?;
    st.kick();
    let u = one(&st, &admin, id).await?;
    out(&st, u).await
}

pub async fn remove(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
) -> ApiResult<Json<serde_json::Value>> {
    one(&st, &admin, id).await?;
    sqlx::query("DELETE FROM users WHERE id = $1")
        .bind(id)
        .execute(&st.db)
        .await?;
    st.kick();
    Ok(Json(json!({ "detail": "deleted" })))
}

pub async fn reset_usage(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
) -> ApiResult<Json<UserOut>> {
    one(&st, &admin, id).await?;
    sqlx::query(
        "UPDATE users SET used_bytes = 0, last_reset_at = now(),
                status = CASE WHEN status = 'limited' THEN 'active' ELSE status END
         WHERE id = $1",
    )
    .bind(id)
    .execute(&st.db)
    .await?;
    crate::sync::evaluate_statuses(&st.db).await?;
    st.kick();
    let u = one(&st, &admin, id).await?;
    out(&st, u).await
}

pub async fn revoke_sub(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
) -> ApiResult<Json<UserOut>> {
    one(&st, &admin, id).await?;
    sqlx::query("UPDATE users SET sub_token = $2, dns_token = $3 WHERE id = $1")
        .bind(id)
        .bind(random_token(16))
        .bind(random_token(12))
        .execute(&st.db)
        .await?;
    st.kick();
    let u = one(&st, &admin, id).await?;
    out(&st, u).await
}

#[derive(Deserialize)]
pub struct IpBody {
    ip: String,
}

pub async fn add_ip(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
    Json(b): Json<IpBody>,
) -> ApiResult<Json<UserOut>> {
    let u = one(&st, &admin, id).await?;
    let ip = canonical_ip(&b.ip)?;
    let mut tx = st.db.begin().await?;
    if let Some(limit) = u.device_limit {
        let (n,): (i64,) =
            sqlx::query_as("SELECT count(*) FROM user_ips WHERE user_id = $1 AND ip <> $2")
                .bind(id)
                .bind(&ip)
                .fetch_one(&mut *tx)
                .await?;
        if n >= limit as i64 {
            return Err(ApiError::Conflict("device limit reached".into()));
        }
    }
    insert_ip(&mut tx, id, &ip).await?;
    tx.commit().await?;
    st.kick();
    out(&st, u).await
}

pub async fn remove_ip(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path((id, ip)): Path<(i64, String)>,
) -> ApiResult<Json<UserOut>> {
    let u = one(&st, &admin, id).await?;
    let ip = canonical_ip(&ip)?;
    sqlx::query("DELETE FROM user_ips WHERE user_id = $1 AND ip = $2")
        .bind(id)
        .bind(&ip)
        .execute(&st.db)
        .await?;
    st.kick();
    out(&st, u).await
}

/// Registers `ip` for `user`; an address that belongs to another user is refused.
pub async fn insert_ip(tx: &mut Transaction<'_, Postgres>, user: i64, ip: &str) -> ApiResult<()> {
    let owner: Option<(i64,)> = sqlx::query_as("SELECT user_id FROM user_ips WHERE ip = $1")
        .bind(ip)
        .fetch_optional(&mut **tx)
        .await?;
    match owner {
        Some((u,)) if u == user => Ok(()),
        Some(_) => Err(ApiError::Conflict(format!(
            "{ip} is registered to another user"
        ))),
        None => {
            sqlx::query("INSERT INTO user_ips (user_id, ip) VALUES ($1, $2)")
                .bind(user)
                .bind(ip)
                .execute(&mut **tx)
                .await?;
            Ok(())
        }
    }
}

fn check_limits(data_limit: Option<i64>, device_limit: Option<i32>) -> Result<(), ApiError> {
    if data_limit.is_some_and(|v| v < 0) || device_limit.is_some_and(|v| v < 0) {
        return Err(ApiError::bad("limits cannot be negative"));
    }
    Ok(())
}
