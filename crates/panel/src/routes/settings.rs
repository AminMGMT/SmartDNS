//! Panel-wide settings: the subscription page, cleanup and node health.

use axum::Json;
use axum::extract::State;

use crate::AppState;
use crate::auth::AuthAdmin;
use crate::db::{self, CleanupSettings, HealthSettings, SubscriptionSettings};
use crate::error::{ApiError, ApiResult};

pub async fn get_subscription(
    State(st): State<AppState>,
    a: AuthAdmin,
) -> ApiResult<Json<SubscriptionSettings>> {
    a.require_sudo()?;
    Ok(Json(db::setting_or_default(&st.db, "subscription").await?))
}

pub async fn put_subscription(
    State(st): State<AppState>,
    a: AuthAdmin,
    Json(mut b): Json<SubscriptionSettings>,
) -> ApiResult<Json<SubscriptionSettings>> {
    a.require_sudo()?;
    b.title = b.title.trim().to_string();
    if b.title.is_empty() || b.title.len() > 60 {
        return Err(ApiError::bad("title must be 1-60 characters"));
    }
    if b.announcement.len() > 500 {
        return Err(ApiError::bad("the announcement can be at most 500 characters"));
    }
    b.support_url = b
        .support_url
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if let Some(u) = &b.support_url {
        let ok = u.starts_with("https://")
            || u.starts_with("http://")
            || u.starts_with("mailto:")
            || u.starts_with("tg://");
        if !ok || u.len() > 300 {
            return Err(ApiError::bad(
                "support link must start with https://, http://, mailto: or tg://",
            ));
        }
    }
    if b.extra_guides.len() > 20 {
        return Err(ApiError::bad("at most 20 guides of your own"));
    }
    for g in &mut b.extra_guides {
        g.title = g.title.trim().to_string();
        g.steps.retain(|s| !s.trim().is_empty());
        if g.title.is_empty() || g.title.len() > 60 {
            return Err(ApiError::bad("every guide needs a title of 1-60 characters"));
        }
        if g.steps.is_empty() || g.steps.len() > 12 || g.steps.iter().any(|s| s.len() > 300) {
            return Err(ApiError::bad(format!(
                "{}: 1-12 steps of at most 300 characters",
                g.title
            )));
        }
    }
    db::set_setting(&st.db, "subscription", &b).await?;
    Ok(Json(b))
}

pub async fn get_cleanup(
    State(st): State<AppState>,
    a: AuthAdmin,
) -> ApiResult<Json<CleanupSettings>> {
    a.require_sudo()?;
    Ok(Json(db::setting_or_default(&st.db, "cleanup").await?))
}

pub async fn put_cleanup(
    State(st): State<AppState>,
    a: AuthAdmin,
    Json(b): Json<CleanupSettings>,
) -> ApiResult<Json<CleanupSettings>> {
    a.require_sudo()?;
    let days_ok = |d: Option<i32>| d.is_none_or(|d| (1..=3650).contains(&d));
    if !days_ok(b.delete_expired_after_days) || !days_ok(b.usage_retention_days) {
        return Err(ApiError::bad("days must be 1-3650"));
    }
    if !(1..=365).contains(&b.node_stats_retention_days) {
        return Err(ApiError::bad("node statistics can be kept 1-365 days"));
    }
    db::set_setting(&st.db, "cleanup", &b).await?;
    st.kick();
    Ok(Json(b))
}

pub async fn get_health(
    State(st): State<AppState>,
    a: AuthAdmin,
) -> ApiResult<Json<HealthSettings>> {
    a.require_sudo()?;
    Ok(Json(db::setting_or_default(&st.db, "health").await?))
}

pub async fn put_health(
    State(st): State<AppState>,
    a: AuthAdmin,
    Json(b): Json<HealthSettings>,
) -> ApiResult<Json<HealthSettings>> {
    a.require_sudo()?;
    if !(1..=20).contains(&b.fail_threshold) || !(1..=20).contains(&b.recover_threshold) {
        return Err(ApiError::bad("thresholds must be 1-20 checks"));
    }
    if !(50..=10_000).contains(&b.slow_ms) {
        return Err(ApiError::bad("slow must be 50-10000 ms"));
    }
    db::set_setting(&st.db, "health", &b).await?;
    Ok(Json(b))
}
