use std::collections::HashMap;

use axum::Json;
use axum::extract::State;
use serde_json::json;

use crate::AppState;
use crate::auth::AuthAdmin;
use crate::db;
use crate::error::ApiResult;

/// Dashboard numbers, scoped to the caller's own users for non-sudo admins.
pub async fn stats(
    State(st): State<AppState>,
    admin: AuthAdmin,
) -> ApiResult<Json<serde_json::Value>> {
    let owner = admin.owner_scope();
    let by_status: Vec<(String, i64)> =
        sqlx::query_as("SELECT status, count(*) FROM users WHERE ($1::bigint IS NULL OR admin_id = $1) GROUP BY status")
            .bind(owner)
            .fetch_all(&st.db)
            .await?;
    let (total_used, online): (i64, i64) = sqlx::query_as(
        "SELECT COALESCE(sum(lifetime_used_bytes), 0)::bigint,
                count(*) FILTER (WHERE online_at > now() - interval '2 minutes')
         FROM users WHERE ($1::bigint IS NULL OR admin_id = $1)",
    )
    .bind(owner)
    .fetch_one(&st.db)
    .await?;
    let by_status: HashMap<String, i64> = by_status.into_iter().collect();
    let total_users: i64 = by_status.values().sum();
    let mut out = json!({
        "total_users": total_users,
        "users_by_status": by_status,
        "online_users": online,
        "total_used_bytes": total_used,
    });
    if admin.is_sudo {
        let (nodes, connected): (i64, i64) = sqlx::query_as(
            "SELECT count(*), count(*) FILTER (WHERE status = 'connected') FROM nodes WHERE NOT disabled",
        )
        .fetch_one(&st.db)
        .await?;
        out["nodes_total"] = json!(nodes);
        out["nodes_connected"] = json!(connected);
        out["config_version"] = json!(
            db::get_setting::<u64>(&st.db, "config_version")
                .await?
                .unwrap_or(0)
        );
    }
    Ok(Json(out))
}

#[derive(serde::Deserialize)]
pub struct SeriesQuery {
    days: Option<i32>,
}

/// Daily traffic for the last `days` days (default 30), zero-filled, scoped like `stats`.
pub async fn usage_series(
    State(st): State<AppState>,
    admin: AuthAdmin,
    axum::extract::Query(q): axum::extract::Query<SeriesQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    let owner = (!admin.is_sudo).then_some(admin.id);
    let days = q.days.unwrap_or(30).clamp(1, 365);
    let rows: Vec<(chrono::NaiveDate, i64, i64)> = sqlx::query_as(
        "SELECT d::date AS day,
                COALESCE(sum(ud.up), 0)::bigint,
                COALESCE(sum(ud.down), 0)::bigint
         FROM generate_series(current_date - ($1 - 1), current_date, interval '1 day') AS d
         LEFT JOIN usage_daily ud ON ud.day = d::date
             AND ($2::bigint IS NULL OR ud.user_id IN (SELECT id FROM users WHERE admin_id = $2))
         GROUP BY d ORDER BY d",
    )
    .bind(days)
    .bind(owner)
    .fetch_all(&st.db)
    .await?;
    let points: Vec<_> = rows
        .into_iter()
        .map(|(day, up, down)| json!({ "day": day, "up": up, "down": down }))
        .collect();
    Ok(Json(json!({ "days": days, "points": points })))
}

/// Things that need attention, newest first: nodes that stopped answering,
/// users that ran out of data or time, users close to their limit.
type Ts = chrono::DateTime<chrono::Utc>;
/// id, username, status, expire_at, used_bytes, data_limit
type AlertUser = (i64, String, String, Option<Ts>, i64, Option<i64>);

pub async fn alerts(
    State(st): State<AppState>,
    admin: AuthAdmin,
) -> ApiResult<Json<serde_json::Value>> {
    let owner = (!admin.is_sudo).then_some(admin.id);
    let mut out = Vec::new();
    if admin.is_sudo {
        let nodes: Vec<(i64, String, Option<String>, Option<Ts>)> = sqlx::query_as(
            "SELECT id, name, message, last_seen_at FROM nodes WHERE status = 'error' AND NOT disabled ORDER BY id",
        )
        .fetch_all(&st.db)
        .await?;
        for (id, name, message, last_seen) in nodes {
            out.push(json!({
                "level": "critical", "kind": "node_down", "node_id": id,
                "title": format!("{name} is not answering"),
                "detail": message.unwrap_or_default(),
                "at": last_seen,
            }));
        }
    }
    let users: Vec<AlertUser> = sqlx::query_as(
        "SELECT id, username, status, expire_at, used_bytes, data_limit FROM users
         WHERE ($1::bigint IS NULL OR admin_id = $1)
           AND (status IN ('limited', 'expired')
                OR (status = 'active' AND data_limit > 0 AND used_bytes >= data_limit * 0.9)
                OR (status = 'active' AND expire_at BETWEEN now() AND now() + interval '3 days'))
         ORDER BY COALESCE(expire_at, now()) DESC LIMIT 50",
    )
    .bind(owner)
    .fetch_all(&st.db)
    .await?;
    for (id, username, status, expire_at, used, limit) in users {
        let (level, kind, title) = match status.as_str() {
            "limited" => (
                "warning",
                "user_limited",
                format!("{username} used all of their data"),
            ),
            "expired" => ("warning", "user_expired", format!("{username} expired")),
            _ if limit.is_some_and(|l| used >= l * 9 / 10) => (
                "info",
                "user_near_limit",
                format!("{username} is past 90% of their data"),
            ),
            _ => (
                "info",
                "user_expiring",
                format!("{username} expires within 3 days"),
            ),
        };
        out.push(json!({
            "level": level, "kind": kind, "user_id": id, "title": title,
            "used_bytes": used, "data_limit": limit, "at": expire_at,
        }));
    }
    Ok(Json(json!(out)))
}

/// admin id, username, bytes, users, active users
type AdminTraffic = (Option<i64>, Option<String>, i64, i64, i64);

#[derive(serde::Deserialize)]
pub struct StatsQuery {
    days: Option<i32>,
}

/// Traffic over a period split by node, admin and status, plus new users per
/// day. Resellers see only their own users.
pub async fn statistics(
    State(st): State<AppState>,
    admin: AuthAdmin,
    axum::extract::Query(q): axum::extract::Query<StatsQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    let owner = admin.owner_scope();
    let days = q.days.unwrap_or(30).clamp(1, 365);
    let scope = "($2::bigint IS NULL OR ud.user_id IN (SELECT id FROM users WHERE admin_id = $2))";
    let by_node: Vec<(Option<i64>, Option<String>, i64, i64)> = sqlx::query_as(&format!(
        "SELECT ud.node_id, n.name, COALESCE(sum(ud.up), 0)::bigint, COALESCE(sum(ud.down), 0)::bigint
         FROM usage_daily ud LEFT JOIN nodes n ON n.id = ud.node_id
         WHERE ud.day > current_date - $1 AND {scope}
         GROUP BY ud.node_id, n.name ORDER BY 3 + 4 DESC"
    ))
    .bind(days)
    .bind(owner)
    .fetch_all(&st.db)
    .await?;
    let series: Vec<(chrono::NaiveDate, i64, i64, i64)> = sqlx::query_as(&format!(
        "SELECT d::date,
                COALESCE((SELECT sum(ud.up + ud.down) FROM usage_daily ud WHERE ud.day = d::date AND {scope}), 0)::bigint,
                (SELECT count(*) FROM users u WHERE u.created_at::date = d::date
                    AND ($2::bigint IS NULL OR u.admin_id = $2)),
                COALESCE((SELECT count(DISTINCT ud.user_id) FROM usage_daily ud WHERE ud.day = d::date AND {scope}), 0)
         FROM generate_series(current_date - ($1 - 1), current_date, interval '1 day') AS d
         ORDER BY d"
    ))
    .bind(days)
    .bind(owner)
    .fetch_all(&st.db)
    .await?;
    let top: Vec<(i64, String, i64)> = sqlx::query_as(&format!(
        "SELECT u.id, u.username, sum(ud.up + ud.down)::bigint AS b
         FROM usage_daily ud JOIN users u ON u.id = ud.user_id
         WHERE ud.day > current_date - $1 AND {scope}
         GROUP BY u.id, u.username ORDER BY b DESC LIMIT 10"
    ))
    .bind(days)
    .bind(owner)
    .fetch_all(&st.db)
    .await?;
    let mut out = json!({
        "days": days,
        "by_node": by_node.into_iter().map(|(id, name, up, down)| json!({
            "node_id": id, "name": name.unwrap_or_else(|| "Removed node".into()), "up": up, "down": down,
        })).collect::<Vec<_>>(),
        "series": series.into_iter().map(|(day, bytes, new_users, active)| json!({
            "day": day, "bytes": bytes, "new_users": new_users, "active_users": active,
        })).collect::<Vec<_>>(),
        "top_users": top.into_iter().map(|(id, username, bytes)| json!({
            "user_id": id, "username": username, "bytes": bytes,
        })).collect::<Vec<_>>(),
    });
    if admin.is_sudo {
        let by_admin: Vec<AdminTraffic> = sqlx::query_as(
            "SELECT u.admin_id, a.username,
                    COALESCE(sum(ud.up + ud.down), 0)::bigint,
                    count(DISTINCT u.id),
                    count(DISTINCT u.id) FILTER (WHERE u.status = 'active')
             FROM users u LEFT JOIN admins a ON a.id = u.admin_id
             LEFT JOIN usage_daily ud ON ud.user_id = u.id AND ud.day > current_date - $1
             GROUP BY u.admin_id, a.username ORDER BY 3 DESC",
        )
        .bind(days)
        .fetch_all(&st.db)
        .await?;
        out["by_admin"] = json!(
            by_admin
                .into_iter()
                .map(|(id, name, bytes, users, active)| json!({
                    "admin_id": id, "username": name.unwrap_or_else(|| "No owner".into()),
                    "bytes": bytes, "users": users, "active_users": active,
                }))
                .collect::<Vec<_>>()
        );
    }
    Ok(Json(out))
}

/// CPU, memory and disk of the panel host and of every node.
pub async fn resources(
    State(st): State<AppState>,
    admin: AuthAdmin,
) -> ApiResult<Json<serde_json::Value>> {
    admin.require_sudo()?;
    let (db_size,): (i64,) = sqlx::query_as("SELECT pg_database_size(current_database())")
        .fetch_one(&st.db)
        .await?;
    let nodes: Vec<(i64, String, String, serde_json::Value)> = sqlx::query_as(
        "SELECT id, name, status, stats FROM nodes WHERE NOT disabled ORDER BY id",
    )
    .fetch_all(&st.db)
    .await?;
    Ok(Json(json!({
        "panel": {
            "system": smartdns_shared::sys::read(),
            "uptime_secs": st.started.elapsed().as_secs(),
            "version": env!("CARGO_PKG_VERSION"),
            "database_bytes": db_size,
        },
        "nodes": nodes.into_iter().map(|(id, name, status, stats)| json!({
            "id": id, "name": name, "status": status,
            "system": stats.get("system").cloned().unwrap_or(serde_json::Value::Null),
        })).collect::<Vec<_>>(),
    })))
}
