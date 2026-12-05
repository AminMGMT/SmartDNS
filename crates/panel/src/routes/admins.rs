use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, State};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::{double, validate_name};
use crate::AppState;
use crate::auth::{self, AuthAdmin, PERMISSIONS};
use crate::error::{ApiError, ApiResult};

#[derive(Deserialize)]
pub struct Login {
    username: String,
    password: String,
    /// The 6-digit code, for admins with two-factor sign-in.
    code: Option<String>,
}

pub async fn login(
    State(st): State<AppState>,
    Json(b): Json<Login>,
) -> ApiResult<Json<serde_json::Value>> {
    let row: Option<(i64, String, bool, bool, Option<String>)> = sqlx::query_as(
        "SELECT id, password_hash, disabled, totp_enabled, totp_secret FROM admins WHERE username = $1",
    )
    .bind(&b.username)
    .fetch_optional(&st.db)
    .await?;
    match row {
        Some((id, hash, false, totp, secret)) if auth::verify_password(&b.password, &hash) => {
            if totp {
                match (&b.code, &secret) {
                    (Some(c), Some(s)) if auth::totp_verify(s, c) => {}
                    (Some(_), _) => return Err(ApiError::TotpRequired("that code is wrong")),
                    (None, _) => return Err(ApiError::TotpRequired("two-factor code required")),
                }
            }
            sqlx::query("UPDATE admins SET last_login_at = now() WHERE id = $1")
                .bind(id)
                .execute(&st.db)
                .await?;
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
    role_id: Option<i64>,
    role_name: Option<String>,
    note: String,
    totp_enabled: bool,
    last_login_at: Option<DateTime<Utc>>,
    users_count: i64,
    active_users: i64,
    /// Data used by this admin's users since the admin's usage was last reset.
    used_bytes: i64,
    created_at: DateTime<Utc>,
}

const SELECT: &str = "SELECT a.id, a.username, a.is_sudo, a.disabled, a.max_users, a.max_data_bytes, a.created_at,
        a.role_id, r.name AS role_name, a.note, a.totp_enabled, a.last_login_at,
        (SELECT count(*) FROM users u WHERE u.admin_id = a.id) AS users_count,
        (SELECT count(*) FROM users u WHERE u.admin_id = a.id AND u.status = 'active') AS active_users,
        GREATEST((SELECT COALESCE(sum(u.lifetime_used_bytes), 0)::bigint FROM users u WHERE u.admin_id = a.id)
                 - a.used_offset, 0)::bigint AS used_bytes
    FROM admins a LEFT JOIN admin_roles r ON r.id = a.role_id";

async fn fetch(st: &AppState, id: i64) -> ApiResult<AdminOut> {
    Ok(sqlx::query_as(&format!("{SELECT} WHERE a.id = $1"))
        .bind(id)
        .fetch_one(&st.db)
        .await?)
}

/// The signed-in admin, with what they are allowed to do.
pub async fn me(
    State(st): State<AppState>,
    admin: AuthAdmin,
) -> ApiResult<Json<serde_json::Value>> {
    let a = fetch(&st, admin.id).await?;
    let perms: HashMap<&str, bool> = PERMISSIONS
        .iter()
        .map(|(k, _)| (*k, admin.can(k)))
        .collect();
    let mut v = serde_json::to_value(a).map_err(anyhow::Error::from)?;
    v["permissions"] = json!(perms);
    v["limits"] = json!(admin.limits);
    Ok(Json(v))
}

#[derive(Deserialize)]
pub struct PasswordChange {
    current_password: String,
    new_password: String,
}

/// Any admin may change their own password, given the current one.
pub async fn change_password(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Json(b): Json<PasswordChange>,
) -> ApiResult<Json<serde_json::Value>> {
    check_password(&b.new_password)?;
    verify_current(&st, admin.id, &b.current_password).await?;
    sqlx::query("UPDATE admins SET password_hash = $1 WHERE id = $2")
        .bind(auth::hash_password(&b.new_password)?)
        .bind(admin.id)
        .execute(&st.db)
        .await?;
    Ok(Json(json!({ "ok": true })))
}

async fn verify_current(st: &AppState, id: i64, pw: &str) -> ApiResult<()> {
    let (hash,): (String,) = sqlx::query_as("SELECT password_hash FROM admins WHERE id = $1")
        .bind(id)
        .fetch_one(&st.db)
        .await?;
    if auth::verify_password(pw, &hash) {
        Ok(())
    } else {
        Err(ApiError::bad("current password is wrong"))
    }
}

// ------------------------------------------------------------------ two-factor

/// Starts two-factor setup: a new secret that is not used until confirmed.
pub async fn totp_setup(
    State(st): State<AppState>,
    admin: AuthAdmin,
) -> ApiResult<Json<serde_json::Value>> {
    let (username, enabled): (String, bool) =
        sqlx::query_as("SELECT username, totp_enabled FROM admins WHERE id = $1")
            .bind(admin.id)
            .fetch_one(&st.db)
            .await?;
    if enabled {
        return Err(ApiError::bad("two-factor sign-in is already on"));
    }
    let secret = auth::totp_new_secret();
    sqlx::query("UPDATE admins SET totp_secret = $2 WHERE id = $1")
        .bind(admin.id)
        .bind(&secret)
        .execute(&st.db)
        .await?;
    let issuer = "SmartDNS";
    let url = format!(
        "otpauth://totp/{issuer}:{username}?secret={secret}&issuer={issuer}&algorithm=SHA1&digits=6&period=30"
    );
    Ok(Json(json!({ "secret": secret, "otpauth_url": url })))
}

#[derive(Deserialize)]
pub struct CodeBody {
    code: String,
}

pub async fn totp_enable(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Json(b): Json<CodeBody>,
) -> ApiResult<Json<serde_json::Value>> {
    let (secret,): (Option<String>,) =
        sqlx::query_as("SELECT totp_secret FROM admins WHERE id = $1")
            .bind(admin.id)
            .fetch_one(&st.db)
            .await?;
    let secret = secret.ok_or_else(|| ApiError::bad("start the setup first"))?;
    if !auth::totp_verify(&secret, &b.code) {
        return Err(ApiError::bad(
            "that code is wrong; check the time on your phone",
        ));
    }
    sqlx::query("UPDATE admins SET totp_enabled = true WHERE id = $1")
        .bind(admin.id)
        .execute(&st.db)
        .await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct PasswordBody {
    password: String,
}

pub async fn totp_disable(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Json(b): Json<PasswordBody>,
) -> ApiResult<Json<serde_json::Value>> {
    verify_current(&st, admin.id, &b.password).await?;
    sqlx::query("UPDATE admins SET totp_enabled = false, totp_secret = NULL WHERE id = $1")
        .bind(admin.id)
        .execute(&st.db)
        .await?;
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ first run

/// Whether the panel still needs its first admin.
pub async fn setup_status(State(st): State<AppState>) -> ApiResult<Json<serde_json::Value>> {
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM admins")
        .fetch_one(&st.db)
        .await?;
    Ok(Json(json!({ "needed": n == 0 })))
}

#[derive(Deserialize)]
pub struct SetupBody {
    username: String,
    password: String,
}

/// Creates the first sudo admin. Refused once any admin exists.
pub async fn setup(
    State(st): State<AppState>,
    Json(b): Json<SetupBody>,
) -> ApiResult<Json<serde_json::Value>> {
    validate_name(&b.username, "username")?;
    check_password(&b.password)?;
    let mut tx = st.db.begin().await?;
    // Serialise concurrent first-run requests.
    sqlx::query("LOCK TABLE admins IN EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM admins")
        .fetch_one(&mut *tx)
        .await?;
    if n > 0 {
        return Err(ApiError::Conflict("the panel is already set up".into()));
    }
    let (id,): (i64,) = sqlx::query_as(
        "INSERT INTO admins (username, password_hash, is_sudo, last_login_at) VALUES ($1, $2, true, now()) RETURNING id",
    )
    .bind(&b.username)
    .bind(auth::hash_password(&b.password)?)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    let token = auth::issue_token(&st.jwt, id, &b.username)?;
    Ok(Json(
        json!({ "access_token": token, "token_type": "bearer" }),
    ))
}

// ------------------------------------------------------------------ managing admins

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
    Ok(Json(fetch(&st, id).await?))
}

#[derive(Deserialize)]
pub struct AdminCreate {
    username: String,
    password: String,
    #[serde(default)]
    is_sudo: bool,
    max_users: Option<i32>,
    max_data_bytes: Option<i64>,
    role_id: Option<i64>,
    #[serde(default)]
    note: String,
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
        "INSERT INTO admins (username, password_hash, is_sudo, max_users, max_data_bytes, role_id, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
    )
    .bind(&b.username)
    .bind(hash)
    .bind(b.is_sudo)
    .bind(b.max_users)
    .bind(b.max_data_bytes)
    .bind(b.role_id.filter(|_| !b.is_sudo))
    .bind(b.note.trim())
    .fetch_one(&st.db)
    .await?;
    Ok(Json(fetch(&st, id).await?))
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
    #[serde(default, deserialize_with = "double")]
    role_id: Option<Option<i64>>,
    note: Option<String>,
    /// Turns off two-factor sign-in, for an admin who lost their phone.
    #[serde(default)]
    reset_totp: bool,
}

type AdminEdit = (bool, bool, Option<i32>, Option<i64>, Option<i64>, String);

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
    let (mut is_sudo, mut disabled, mut max_users, mut max_data, mut role, mut note): AdminEdit =
        sqlx::query_as(
            "SELECT is_sudo, disabled, max_users, max_data_bytes, role_id, note FROM admins WHERE id = $1 FOR UPDATE",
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
    if let Some(v) = b.role_id {
        role = v;
    }
    if let Some(v) = b.note {
        note = v.trim().to_string();
    }
    if is_sudo {
        role = None;
    }
    sqlx::query(
        "UPDATE admins SET is_sudo = $2, disabled = $3, max_users = $4, max_data_bytes = $5, role_id = $6, note = $7
         WHERE id = $1",
    )
    .bind(id)
    .bind(is_sudo)
    .bind(disabled)
    .bind(max_users)
    .bind(max_data)
    .bind(role)
    .bind(&note)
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
    if b.reset_totp {
        sqlx::query("UPDATE admins SET totp_enabled = false, totp_secret = NULL WHERE id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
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

#[derive(Deserialize)]
pub struct AdminUsersAction {
    /// disable, enable, reset_usage, delete
    action: String,
}

/// One action on every user of an admin.
pub async fn users_action(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
    Json(b): Json<AdminUsersAction>,
) -> ApiResult<Json<serde_json::Value>> {
    admin.require_sudo()?;
    fetch(&st, id).await?;
    let sql = match b.action.as_str() {
        "disable" => {
            "UPDATE users SET status = 'disabled' WHERE admin_id = $1 AND status <> 'disabled'"
        }
        "enable" => "UPDATE users SET status = 'active' WHERE admin_id = $1 AND status = 'disabled'",
        "reset_usage" => {
            "UPDATE users SET used_bytes = 0, last_reset_at = now(),
                    status = CASE WHEN status = 'limited' THEN 'active' ELSE status END
             WHERE admin_id = $1"
        }
        "delete" => "DELETE FROM users WHERE admin_id = $1",
        _ => return Err(ApiError::bad("unknown action")),
    };
    let r = sqlx::query(sql).bind(id).execute(&st.db).await?;
    crate::sync::evaluate_statuses(&st.db).await?;
    st.kick();
    Ok(Json(json!({ "affected": r.rows_affected() })))
}

/// Starts the admin's data count from zero again (their users keep their own counts).
pub async fn reset_usage(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
) -> ApiResult<Json<AdminOut>> {
    admin.require_sudo()?;
    sqlx::query(
        "UPDATE admins SET used_offset =
             (SELECT COALESCE(sum(lifetime_used_bytes), 0)::bigint FROM users WHERE admin_id = $1)
         WHERE id = $1",
    )
    .bind(id)
    .execute(&st.db)
    .await?;
    st.kick();
    Ok(Json(fetch(&st, id).await?))
}

fn check_password(pw: &str) -> Result<(), ApiError> {
    if pw.len() < 8 {
        Err(ApiError::bad("password must be at least 8 characters"))
    } else {
        Ok(())
    }
}
