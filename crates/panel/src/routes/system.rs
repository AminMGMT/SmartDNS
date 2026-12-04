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
    let owner = (!admin.is_sudo).then_some(admin.id);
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
