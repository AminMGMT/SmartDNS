//! Services (named domain groups), profiles (what each service does, plus custom
//! rules) and the settings every node gets.

use axum::Json;
use axum::extract::{Path, State};
use serde::{Deserialize, Serialize};
use serde_json::json;
use smartdns_shared::{Rule, RuleAction};

use super::canonical_domain;
use crate::AppState;
use crate::auth::AuthAdmin;
use crate::db::{self, NodeDefaults};
use crate::error::{ApiError, ApiResult};

// ---------- services ----------

#[derive(Serialize, sqlx::FromRow)]
pub struct ServiceOut {
    id: i64,
    name: String,
    category: String,
    domains: Vec<String>,
}

#[derive(Deserialize)]
pub struct ServiceIn {
    name: String,
    #[serde(default = "general")]
    category: String,
    domains: Vec<String>,
}

fn general() -> String {
    "general".into()
}

fn clean_domains(v: &[String]) -> ApiResult<Vec<String>> {
    let mut out: Vec<String> = v
        .iter()
        .map(|d| canonical_domain(d))
        .collect::<Result<_, _>>()?;
    out.sort();
    out.dedup();
    Ok(out)
}

pub async fn list_services(
    State(st): State<AppState>,
    _a: AuthAdmin,
) -> ApiResult<Json<Vec<ServiceOut>>> {
    Ok(Json(
        sqlx::query_as("SELECT id, name, category, domains FROM services ORDER BY category, name")
            .fetch_all(&st.db)
            .await?,
    ))
}

pub async fn create_service(
    State(st): State<AppState>,
    a: AuthAdmin,
    Json(b): Json<ServiceIn>,
) -> ApiResult<Json<ServiceOut>> {
    a.require_sudo()?;
    let domains = clean_domains(&b.domains)?;
    Ok(Json(
        sqlx::query_as("INSERT INTO services (name, category, domains) VALUES ($1, $2, $3) RETURNING id, name, category, domains")
            .bind(b.name.trim())
            .bind(b.category.trim())
            .bind(domains)
            .fetch_one(&st.db)
            .await?,
    ))
}

pub async fn modify_service(
    State(st): State<AppState>,
    a: AuthAdmin,
    Path(id): Path<i64>,
    Json(b): Json<ServiceIn>,
) -> ApiResult<Json<ServiceOut>> {
    a.require_sudo()?;
    let domains = clean_domains(&b.domains)?;
    let s = sqlx::query_as(
        "UPDATE services SET name = $2, category = $3, domains = $4 WHERE id = $1 RETURNING id, name, category, domains",
    )
    .bind(id)
    .bind(b.name.trim())
    .bind(b.category.trim())
    .bind(domains)
    .fetch_one(&st.db)
    .await?;
    st.kick();
    Ok(Json(s))
}

pub async fn remove_service(
    State(st): State<AppState>,
    a: AuthAdmin,
    Path(id): Path<i64>,
) -> ApiResult<Json<serde_json::Value>> {
    a.require_sudo()?;
    let r = sqlx::query("DELETE FROM services WHERE id = $1")
        .bind(id)
        .execute(&st.db)
        .await?;
    if r.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    st.kick();
    Ok(Json(json!({ "detail": "deleted" })))
}

// ---------- profiles ----------

#[derive(Serialize, Deserialize, sqlx::FromRow, Clone)]
pub struct ProfileService {
    service_id: i64,
    action: String,
}

#[derive(Serialize)]
pub struct ProfileOut {
    id: i64,
    name: String,
    description: String,
    services: Vec<ProfileService>,
    rules: Vec<Rule>,
}

#[derive(Deserialize)]
pub struct ProfileIn {
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    services: Vec<ProfileService>,
    #[serde(default)]
    rules: Vec<Rule>,
}

async fn fetch_profile(st: &AppState, id: i64) -> ApiResult<ProfileOut> {
    let (id, name, description, rules): (i64, String, String, sqlx::types::Json<Vec<Rule>>) =
        sqlx::query_as("SELECT id, name, description, rules FROM profiles WHERE id = $1")
            .bind(id)
            .fetch_one(&st.db)
            .await?;
    let services = sqlx::query_as(
        "SELECT service_id, action FROM profile_services WHERE profile_id = $1 ORDER BY service_id",
    )
    .bind(id)
    .fetch_all(&st.db)
    .await?;
    Ok(ProfileOut {
        id,
        name,
        description,
        services,
        rules: rules.0,
    })
}

fn clean_profile(b: &ProfileIn) -> ApiResult<Vec<Rule>> {
    if b.name.trim().is_empty() {
        return Err(ApiError::bad("name is required"));
    }
    for s in &b.services {
        if !matches!(s.action.as_str(), "proxy" | "block" | "direct") {
            return Err(ApiError::bad(
                "service action must be proxy, block or direct",
            ));
        }
    }
    b.rules
        .iter()
        .map(|r| {
            if let RuleAction::Rewrite(ip) = &r.action
                && ip.is_unspecified()
            {
                return Err(ApiError::bad("rewrite needs a real address"));
            }
            Ok(Rule {
                pattern: canonical_domain(&r.pattern)?,
                action: r.action.clone(),
            })
        })
        .collect()
}

async fn write_services(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    id: i64,
    services: &[ProfileService],
) -> ApiResult<()> {
    sqlx::query("DELETE FROM profile_services WHERE profile_id = $1")
        .bind(id)
        .execute(&mut **tx)
        .await?;
    for s in services {
        sqlx::query(
            "INSERT INTO profile_services (profile_id, service_id, action) VALUES ($1, $2, $3)
             ON CONFLICT (profile_id, service_id) DO UPDATE SET action = $3",
        )
        .bind(id)
        .bind(s.service_id)
        .bind(&s.action)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

pub async fn list_profiles(
    State(st): State<AppState>,
    _a: AuthAdmin,
) -> ApiResult<Json<Vec<ProfileOut>>> {
    let ids: Vec<(i64,)> = sqlx::query_as("SELECT id FROM profiles ORDER BY id")
        .fetch_all(&st.db)
        .await?;
    let mut out = Vec::with_capacity(ids.len());
    for (id,) in ids {
        out.push(fetch_profile(&st, id).await?);
    }
    Ok(Json(out))
}

pub async fn get_profile(
    State(st): State<AppState>,
    _a: AuthAdmin,
    Path(id): Path<i64>,
) -> ApiResult<Json<ProfileOut>> {
    Ok(Json(fetch_profile(&st, id).await?))
}

pub async fn create_profile(
    State(st): State<AppState>,
    a: AuthAdmin,
    Json(b): Json<ProfileIn>,
) -> ApiResult<Json<ProfileOut>> {
    a.require_sudo()?;
    let rules = clean_profile(&b)?;
    let mut tx = st.db.begin().await?;
    let (id,): (i64,) = sqlx::query_as(
        "INSERT INTO profiles (name, description, rules) VALUES ($1, $2, $3) RETURNING id",
    )
    .bind(b.name.trim())
    .bind(&b.description)
    .bind(sqlx::types::Json(&rules))
    .fetch_one(&mut *tx)
    .await?;
    write_services(&mut tx, id, &b.services).await?;
    tx.commit().await?;
    st.kick();
    Ok(Json(fetch_profile(&st, id).await?))
}

pub async fn modify_profile(
    State(st): State<AppState>,
    a: AuthAdmin,
    Path(id): Path<i64>,
    Json(b): Json<ProfileIn>,
) -> ApiResult<Json<ProfileOut>> {
    a.require_sudo()?;
    let rules = clean_profile(&b)?;
    let mut tx = st.db.begin().await?;
    let r =
        sqlx::query("UPDATE profiles SET name = $2, description = $3, rules = $4 WHERE id = $1")
            .bind(id)
            .bind(b.name.trim())
            .bind(&b.description)
            .bind(sqlx::types::Json(&rules))
            .execute(&mut *tx)
            .await?;
    if r.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    write_services(&mut tx, id, &b.services).await?;
    tx.commit().await?;
    st.kick();
    Ok(Json(fetch_profile(&st, id).await?))
}

pub async fn remove_profile(
    State(st): State<AppState>,
    a: AuthAdmin,
    Path(id): Path<i64>,
) -> ApiResult<Json<serde_json::Value>> {
    a.require_sudo()?;
    let r = sqlx::query("DELETE FROM profiles WHERE id = $1")
        .bind(id)
        .execute(&st.db)
        .await?;
    if r.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    st.kick();
    Ok(Json(json!({ "detail": "deleted" })))
}

// ---------- node settings ----------

pub async fn get_node_settings(
    State(st): State<AppState>,
    a: AuthAdmin,
) -> ApiResult<Json<NodeDefaults>> {
    a.require_sudo()?;
    Ok(Json(db::node_defaults(&st.db).await?))
}

pub async fn put_node_settings(
    State(st): State<AppState>,
    a: AuthAdmin,
    Json(b): Json<NodeDefaults>,
) -> ApiResult<Json<NodeDefaults>> {
    a.require_sudo()?;
    if b.upstreams.is_empty() {
        return Err(ApiError::bad("at least one upstream is required"));
    }
    for u in &b.upstreams {
        let ok = u.parse::<std::net::SocketAddr>().is_ok() || u.parse::<std::net::IpAddr>().is_ok();
        if !ok {
            return Err(ApiError::bad(format!("{u} is not an ip or ip:port")));
        }
    }
    if let Some(p) = b.default_profile {
        let (exists,): (bool,) =
            sqlx::query_as("SELECT EXISTS (SELECT 1 FROM profiles WHERE id = $1)")
                .bind(p)
                .fetch_one(&st.db)
                .await?;
        if !exists {
            return Err(ApiError::bad("default_profile does not exist"));
        }
    }
    db::set_setting(&st.db, "node_defaults", &b).await?;
    st.kick();
    Ok(Json(b))
}
