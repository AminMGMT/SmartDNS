use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, Query, State};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::types::Json as SqlJson;
use sqlx::{Postgres, Transaction};

use super::templates::{self, Template};
use super::{canonical_ip, double, random_token, validate_name};
use crate::AppState;
use crate::auth::AuthAdmin;
use crate::error::{ApiError, ApiResult};

/// What a user switches to when their current plan runs out.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct NextPlan {
    /// Shown in the UI; the numbers below are copied from it when the plan is set.
    pub template_id: Option<i64>,
    /// `None`: unlimited data.
    pub data_limit: Option<i64>,
    /// `None`: never expires.
    pub duration_days: Option<i32>,
    /// Carry over unused data from the current plan.
    #[serde(default)]
    pub add_remaining: bool,
}

#[derive(Serialize, sqlx::FromRow, Clone)]
pub struct UserRow {
    pub id: i64,
    pub username: String,
    pub admin_id: Option<i64>,
    pub profile_id: Option<i64>,
    pub template_id: Option<i64>,
    pub status: String,
    pub data_limit: Option<i64>,
    pub used_bytes: i64,
    pub lifetime_used_bytes: i64,
    pub expire_at: Option<DateTime<Utc>>,
    pub on_hold_duration_secs: Option<i64>,
    pub on_hold_timeout: Option<DateTime<Utc>>,
    pub reset_strategy: String,
    pub last_reset_at: DateTime<Utc>,
    pub device_limit: Option<i32>,
    pub next_plan: Option<SqlJson<NextPlan>>,
    pub auto_delete_days: Option<i32>,
    /// Nodes this user may use; `None` means every node.
    pub node_ids: Option<Vec<i64>>,
    pub sub_token: String,
    pub dns_token: String,
    pub note: String,
    pub online_at: Option<DateTime<Utc>>,
    pub status_changed_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
}

#[derive(Serialize)]
pub struct Device {
    id: i64,
    name: String,
    token: String,
    created_at: DateTime<Utc>,
}

#[derive(Serialize)]
pub struct UserOut {
    #[serde(flatten)]
    user: UserRow,
    admin_username: Option<String>,
    ips: Vec<String>,
    devices: Vec<Device>,
    subscription_url: String,
}

const COLS: &str = "id, username, admin_id, profile_id, template_id, status, data_limit, used_bytes,
    lifetime_used_bytes, expire_at, on_hold_duration_secs, on_hold_timeout, reset_strategy, last_reset_at,
    device_limit, next_plan, auto_delete_days, node_ids, sub_token, dns_token, note, online_at,
    status_changed_at, created_at";

pub const SETTABLE_STATUS: &[&str] = &["active", "disabled", "on_hold"];
pub const RESET: &[&str] = &["no_reset", "day", "week", "month", "year"];

async fn decorate(st: &AppState, rows: Vec<UserRow>) -> ApiResult<Vec<UserOut>> {
    let ids: Vec<i64> = rows.iter().map(|u| u.id).collect();
    let ips: Vec<(i64, String)> = sqlx::query_as(
        "SELECT user_id, ip FROM user_ips WHERE user_id = ANY($1) ORDER BY created_at",
    )
    .bind(&ids)
    .fetch_all(&st.db)
    .await?;
    let devices: Vec<(i64, i64, String, String, DateTime<Utc>)> = sqlx::query_as(
        "SELECT user_id, id, name, token, created_at FROM user_devices WHERE user_id = ANY($1) ORDER BY id",
    )
    .bind(&ids)
    .fetch_all(&st.db)
    .await?;
    let admins: Vec<(i64, String)> = sqlx::query_as(
        "SELECT id, username FROM admins WHERE id IN (SELECT admin_id FROM users WHERE id = ANY($1))",
    )
    .bind(&ids)
    .fetch_all(&st.db)
    .await?;
    let admins: HashMap<i64, String> = admins.into_iter().collect();
    let mut ip_map: HashMap<i64, Vec<String>> = HashMap::new();
    for (u, ip) in ips {
        ip_map.entry(u).or_default().push(ip);
    }
    let mut dev_map: HashMap<i64, Vec<Device>> = HashMap::new();
    for (u, id, name, token, created_at) in devices {
        dev_map.entry(u).or_default().push(Device {
            id,
            name,
            token,
            created_at,
        });
    }
    Ok(rows
        .into_iter()
        .map(|u| UserOut {
            ips: ip_map.remove(&u.id).unwrap_or_default(),
            devices: dev_map.remove(&u.id).unwrap_or_default(),
            admin_username: u.admin_id.and_then(|a| admins.get(&a).cloned()),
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

async fn out(st: &AppState, admin: &AuthAdmin, id: i64) -> ApiResult<Json<UserOut>> {
    let u = one(st, admin, id).await?;
    Ok(Json(decorate(st, vec![u]).await?.remove(0)))
}

// ------------------------------------------------------------------ listing

/// Which users a list or bulk action covers. Query strings cannot use
/// `#[serde(flatten)]` with numbers, so the list query repeats these fields.
#[derive(Deserialize, Default, Clone)]
pub struct Filter {
    pub search: Option<String>,
    pub status: Option<String>,
    pub admin_id: Option<i64>,
    pub profile_id: Option<i64>,
    pub template_id: Option<i64>,
    /// Active users whose time runs out within this many days.
    pub expiring_days: Option<i32>,
    pub online: Option<bool>,
    /// Users who may use this node.
    pub node_id: Option<i64>,
}

const FILTER_SQL: &str = "WHERE ($1::bigint IS NULL OR admin_id = $1)
      AND ($2::text IS NULL OR username ILIKE '%' || $2 || '%' OR note ILIKE '%' || $2 || '%')
      AND ($3::text IS NULL OR status = $3)
      AND ($4::bigint IS NULL OR admin_id = $4)
      AND ($5::bigint IS NULL OR profile_id = $5)
      AND ($6::bigint IS NULL OR template_id = $6)
      AND ($7::int IS NULL OR (expire_at > now() AND expire_at <= now() + make_interval(days => $7)))
      AND ($8::bool IS NULL OR COALESCE(online_at > now() - interval '2 minutes', false) = $8)
      AND ($9::bigint IS NULL OR node_ids IS NULL OR $9 = ANY(node_ids))";

fn bind_filter<'q, O>(
    q: sqlx::query::QueryAs<'q, Postgres, O, sqlx::postgres::PgArguments>,
    admin: &AuthAdmin,
    f: &'q Filter,
) -> sqlx::query::QueryAs<'q, Postgres, O, sqlx::postgres::PgArguments> {
    q.bind(admin.owner_scope())
        .bind(f.search.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .bind(&f.status)
        .bind(f.admin_id)
        .bind(f.profile_id)
        .bind(f.template_id)
        .bind(f.expiring_days)
        .bind(f.online)
        .bind(f.node_id)
}


#[derive(Deserialize)]
pub struct ListQuery {
    search: Option<String>,
    status: Option<String>,
    admin_id: Option<i64>,
    profile_id: Option<i64>,
    template_id: Option<i64>,
    expiring_days: Option<i32>,
    online: Option<bool>,
    node_id: Option<i64>,
    #[serde(default)]
    offset: i64,
    limit: Option<i64>,
    /// `created` (default), `usage`, `expire`, `username`, `online`
    sort: Option<String>,
}

impl ListQuery {
    fn filter(&self) -> Filter {
        Filter {
            search: self.search.clone(),
            status: self.status.clone(),
            admin_id: self.admin_id,
            profile_id: self.profile_id,
            template_id: self.template_id,
            expiring_days: self.expiring_days,
            online: self.online,
            node_id: self.node_id,
        }
    }
}

pub async fn list(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Query(q): Query<ListQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    let limit = q.limit.unwrap_or(100).clamp(1, 1000);
    let order = match q.sort.as_deref() {
        Some("usage") => "used_bytes DESC, id DESC",
        Some("expire") => "expire_at ASC NULLS LAST, id DESC",
        Some("username") => "username ASC",
        Some("online") => "online_at DESC NULLS LAST, id DESC",
        _ => "id DESC",
    };
    let f = q.filter();
    let rows: Vec<UserRow> = bind_filter(
        sqlx::query_as(&format!(
            "SELECT {COLS} FROM users {FILTER_SQL} ORDER BY {order} OFFSET $10 LIMIT $11"
        )),
        &admin,
        &f,
    )
    .bind(q.offset.max(0))
    .bind(limit)
    .fetch_all(&st.db)
    .await?;
    let (total,): (i64,) = bind_filter(
        sqlx::query_as(&format!("SELECT count(*) FROM users {FILTER_SQL}")),
        &admin,
        &f,
    )
    .fetch_one(&st.db)
    .await?;
    Ok(Json(
        json!({ "users": decorate(&st, rows).await?, "total": total }),
    ))
}

pub async fn get_one(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
) -> ApiResult<Json<UserOut>> {
    out(&st, &admin, id).await
}

// ------------------------------------------------------------------ role limits

/// Fields to check against the admin's role; `None` means "not being changed".
#[derive(Default)]
struct Check<'a> {
    data_limit: Option<Option<i64>>,
    expire_at: Option<Option<DateTime<Utc>>>,
    on_hold_secs: Option<Option<i64>>,
    device_limit: Option<Option<i32>>,
    profile_id: Option<Option<i64>>,
    node_ids: Option<Option<&'a [i64]>>,
    reset_strategy: Option<&'a str>,
    next_plan: bool,
    on_hold: bool,
}

fn days_until(t: DateTime<Utc>) -> i64 {
    ((t - Utc::now()).num_seconds() as f64 / 86_400.0).ceil() as i64
}

fn check_role(admin: &AuthAdmin, c: &Check) -> ApiResult<()> {
    if admin.is_sudo {
        return Ok(());
    }
    let l = &admin.limits;
    let gb = |b: i64| format!("{:.0} GB", b as f64 / 1e9);
    if let Some(dl) = c.data_limit {
        match dl {
            None if l.data_limit_max.is_some() => {
                return Err(ApiError::bad("your role does not allow unlimited data"));
            }
            Some(b) if l.data_limit_min.is_some_and(|m| b < m) => {
                return Err(ApiError::bad(format!(
                    "data limit must be at least {}",
                    gb(l.data_limit_min.unwrap())
                )));
            }
            Some(b) if l.data_limit_max.is_some_and(|m| b > m) => {
                return Err(ApiError::bad(format!(
                    "data limit can be at most {}",
                    gb(l.data_limit_max.unwrap())
                )));
            }
            _ => {}
        }
    }
    let days = match (c.on_hold, c.on_hold_secs, c.expire_at) {
        (true, Some(s), _) => Some(s.map(|s| (s + 86_399) / 86_400)),
        (false, _, Some(e)) => Some(e.map(days_until)),
        _ => None,
    };
    if let Some(d) = days {
        match d {
            None if l.expire_days_max.is_some() => {
                return Err(ApiError::bad("your role does not allow accounts that never expire"));
            }
            Some(d) if l.expire_days_min.is_some_and(|m| d < m as i64) => {
                return Err(ApiError::bad(format!(
                    "accounts must last at least {} days",
                    l.expire_days_min.unwrap()
                )));
            }
            Some(d) if l.expire_days_max.is_some_and(|m| d > m as i64) => {
                return Err(ApiError::bad(format!(
                    "accounts can last at most {} days",
                    l.expire_days_max.unwrap()
                )));
            }
            _ => {}
        }
    }
    if let Some(dev) = c.device_limit
        && let Some(max) = l.device_limit_max
        && dev.is_none_or(|d| d > max)
    {
        return Err(ApiError::bad(format!("device limit can be at most {max}")));
    }
    if let Some(p) = c.profile_id
        && let Some(allowed) = &l.allowed_profile_ids
        && p.is_none_or(|p| !allowed.contains(&p))
    {
        return Err(ApiError::bad("you cannot use this profile"));
    }
    if let Some(n) = c.node_ids
        && let Some(allowed) = &l.allowed_node_ids
        && n.is_none_or(|n| n.iter().any(|id| !allowed.contains(id)))
    {
        return Err(ApiError::bad("your role cannot give these servers"));
    }
    if c.reset_strategy.is_some_and(|r| r != "no_reset") && l.allow_reset_strategy == Some(false)
    {
        return Err(ApiError::bad("your role cannot set periodic resets"));
    }
    if c.next_plan && l.allow_next_plan == Some(false) {
        return Err(ApiError::bad("your role cannot set a next plan"));
    }
    if c.on_hold && l.allow_on_hold == Some(false) {
        return Err(ApiError::bad("your role cannot create on-hold accounts"));
    }
    Ok(())
}

// ------------------------------------------------------------------ servers

/// For a role limited to some nodes, "every node" means every node it may give.
fn scope_nodes(admin: &AuthAdmin, ids: Option<Vec<i64>>) -> Option<Vec<i64>> {
    match (ids, &admin.limits.allowed_node_ids) {
        (None, Some(allowed)) if !admin.is_sudo => Some(allowed.clone()),
        (ids, _) => ids,
    }
}

/// Sorts a server list and checks it names existing nodes.
pub async fn check_nodes(st: &AppState, ids: Option<Vec<i64>>) -> ApiResult<Option<Vec<i64>>> {
    let Some(mut ids) = ids else { return Ok(None) };
    ids.sort_unstable();
    ids.dedup();
    if ids.is_empty() {
        return Err(ApiError::bad("pick at least one server"));
    }
    if ids.len() > 64 {
        return Err(ApiError::bad("at most 64 servers"));
    }
    let (found,): (i64,) = sqlx::query_as("SELECT count(*) FROM nodes WHERE id = ANY($1)")
        .bind(&ids)
        .fetch_one(&st.db)
        .await?;
    if found != ids.len() as i64 {
        return Err(ApiError::bad("one of those servers does not exist"));
    }
    Ok(Some(ids))
}

// ------------------------------------------------------------------ plans

/// Everything about a new user except their name and addresses.
#[derive(Clone)]
struct Plan {
    status: String,
    profile_id: Option<i64>,
    node_ids: Option<Vec<i64>>,
    template_id: Option<i64>,
    data_limit: Option<i64>,
    expire_at: Option<DateTime<Utc>>,
    on_hold_duration_secs: Option<i64>,
    on_hold_timeout: Option<DateTime<Utc>>,
    reset_strategy: String,
    device_limit: Option<i32>,
    next_plan: Option<NextPlan>,
    auto_delete_days: Option<i32>,
    note: String,
}

impl Plan {
    fn apply_template(&mut self, t: &Template) {
        self.template_id = Some(t.id);
        self.data_limit = t.data_limit;
        self.reset_strategy = t.reset_strategy.clone();
        self.device_limit = t.device_limit;
        if t.profile_id.is_some() {
            self.profile_id = t.profile_id;
        }
        if t.node_ids.is_some() {
            self.node_ids = t.node_ids.clone();
        }
        match (t.duration_days, t.start_on_first_use) {
            (Some(d), true) => {
                self.status = "on_hold".into();
                self.on_hold_duration_secs = Some(d as i64 * 86_400);
                self.expire_at = None;
            }
            (Some(d), false) => {
                self.status = "active".into();
                self.expire_at = Some(Utc::now() + Duration::days(d as i64));
                self.on_hold_duration_secs = None;
            }
            (None, _) => {
                self.status = "active".into();
                self.expire_at = None;
                self.on_hold_duration_secs = None;
            }
        }
    }

    fn validate(&self) -> ApiResult<()> {
        if !SETTABLE_STATUS.contains(&self.status.as_str()) {
            return Err(ApiError::bad("status must be active, disabled or on_hold"));
        }
        if self.status == "on_hold" && self.on_hold_duration_secs.is_none() {
            return Err(ApiError::bad("on_hold needs on_hold_duration_secs"));
        }
        if !RESET.contains(&self.reset_strategy.as_str()) {
            return Err(ApiError::bad(
                "reset_strategy must be no_reset, day, week, month or year",
            ));
        }
        check_limits(self.data_limit, self.device_limit)?;
        if self.auto_delete_days.is_some_and(|d| !(0..=3650).contains(&d)) {
            return Err(ApiError::bad("auto-delete must be 0-3650 days"));
        }
        Ok(())
    }

    /// Checks role limits. Values that come from an allowed template are trusted.
    fn check_role(&self, admin: &AuthAdmin) -> ApiResult<()> {
        let from_template = self.template_id.is_some();
        if !admin.is_sudo && admin.limits.require_template && !from_template {
            return Err(ApiError::bad("your role creates users from templates only"));
        }
        let mut c = Check {
            next_plan: self.next_plan.is_some(),
            on_hold: self.status == "on_hold" && !from_template,
            node_ids: Some(self.node_ids.as_deref()),
            ..Default::default()
        };
        if !from_template {
            c.data_limit = Some(self.data_limit);
            c.expire_at = Some(self.expire_at);
            c.on_hold_secs = Some(self.on_hold_duration_secs);
            c.device_limit = Some(self.device_limit);
            c.profile_id = Some(self.profile_id);
            c.reset_strategy = Some(&self.reset_strategy);
        }
        check_role(admin, &c)
    }
}

/// Fills in a next plan's numbers from its template, if it names one.
async fn resolve_next_plan(
    st: &AppState,
    admin: &AuthAdmin,
    p: Option<NextPlan>,
) -> ApiResult<Option<NextPlan>> {
    let Some(mut p) = p else { return Ok(None) };
    if let Some(tid) = p.template_id {
        let t = templates::usable(st, admin, tid).await?;
        p.data_limit = t.data_limit;
        p.duration_days = t.duration_days;
    } else {
        if p.data_limit.is_some_and(|v| v <= 0) {
            return Err(ApiError::bad("next plan data must be more than zero"));
        }
        if p.duration_days.is_some_and(|v| !(1..=3650).contains(&v)) {
            return Err(ApiError::bad("next plan must last 1-3650 days"));
        }
        if !admin.is_sudo {
            check_role(
                admin,
                &Check {
                    data_limit: Some(p.data_limit),
                    expire_at: Some(
                        p.duration_days
                            .map(|d| Utc::now() + Duration::days(d as i64)),
                    ),
                    ..Default::default()
                },
            )?;
        }
    }
    Ok(Some(p))
}

/// Locks the admin row and refuses when `extra` more users would pass their cap.
async fn check_user_cap(
    tx: &mut Transaction<'_, Postgres>,
    admin: &AuthAdmin,
    extra: i64,
) -> ApiResult<()> {
    if admin.is_sudo {
        return Ok(());
    }
    let (max, count): (Option<i32>, i64) = sqlx::query_as(
        "SELECT a.max_users, (SELECT count(*) FROM users WHERE admin_id = a.id) FROM admins a WHERE a.id = $1 FOR UPDATE",
    )
    .bind(admin.id)
    .fetch_one(&mut **tx)
    .await?;
    if let Some(m) = max
        && count + extra > m as i64
    {
        let left = (m as i64 - count).max(0);
        return Err(ApiError::bad(format!(
            "you can create {left} more user{}",
            if left == 1 { "" } else { "s" }
        )));
    }
    Ok(())
}

async fn insert_user(
    tx: &mut Transaction<'_, Postgres>,
    admin_id: i64,
    username: &str,
    p: &Plan,
) -> ApiResult<i64> {
    let (id,): (i64,) = sqlx::query_as(
        "INSERT INTO users (username, admin_id, profile_id, template_id, status, data_limit, expire_at,
                            on_hold_duration_secs, on_hold_timeout, reset_strategy, device_limit, next_plan,
                            auto_delete_days, note, sub_token, dns_token, node_ids)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING id",
    )
    .bind(username)
    .bind(admin_id)
    .bind(p.profile_id)
    .bind(p.template_id)
    .bind(&p.status)
    .bind(p.data_limit)
    .bind(p.expire_at)
    .bind(p.on_hold_duration_secs)
    .bind(p.on_hold_timeout)
    .bind(&p.reset_strategy)
    .bind(p.device_limit)
    .bind(p.next_plan.clone().map(SqlJson))
    .bind(p.auto_delete_days)
    .bind(&p.note)
    .bind(random_token(16))
    .bind(random_token(12))
    .bind(&p.node_ids)
    .fetch_one(&mut **tx)
    .await?;
    Ok(id)
}

#[derive(Deserialize)]
pub struct UserCreate {
    username: String,
    template_id: Option<i64>,
    profile_id: Option<i64>,
    /// Servers the user may use; leave out for every server.
    node_ids: Option<Vec<i64>>,
    status: Option<String>,
    data_limit: Option<i64>,
    expire_at: Option<DateTime<Utc>>,
    on_hold_duration_secs: Option<i64>,
    on_hold_timeout: Option<DateTime<Utc>>,
    reset_strategy: Option<String>,
    device_limit: Option<i32>,
    next_plan: Option<NextPlan>,
    auto_delete_days: Option<i32>,
    #[serde(default)]
    note: String,
    #[serde(default)]
    ips: Vec<String>,
}

impl UserCreate {
    async fn plan(&self, st: &AppState, admin: &AuthAdmin) -> ApiResult<(Plan, Option<Template>)> {
        let mut p = Plan {
            status: self.status.clone().unwrap_or_else(|| "active".into()),
            profile_id: self.profile_id,
            node_ids: self.node_ids.clone(),
            template_id: None,
            data_limit: self.data_limit,
            expire_at: self.expire_at,
            on_hold_duration_secs: self.on_hold_duration_secs,
            on_hold_timeout: self.on_hold_timeout,
            reset_strategy: self
                .reset_strategy
                .clone()
                .unwrap_or_else(|| "no_reset".into()),
            device_limit: self.device_limit,
            next_plan: None,
            auto_delete_days: self.auto_delete_days,
            note: self.note.clone(),
        };
        let mut tpl = None;
        if let Some(tid) = self.template_id {
            let t = templates::usable(st, admin, tid).await?;
            p.apply_template(&t);
            tpl = Some(t);
        }
        if p.status != "on_hold" {
            p.on_hold_timeout = None;
        }
        p.next_plan = resolve_next_plan(st, admin, self.next_plan.clone()).await?;
        p.node_ids = check_nodes(st, scope_nodes(admin, p.node_ids)).await?;
        p.validate()?;
        p.check_role(admin)?;
        Ok((p, tpl))
    }
}

pub async fn create(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Json(b): Json<UserCreate>,
) -> ApiResult<Json<UserOut>> {
    admin.require("users.create")?;
    let (plan, tpl) = b.plan(&st, &admin).await?;
    let username = match &tpl {
        Some(t) => format!("{}{}{}", t.username_prefix, b.username, t.username_suffix),
        None => b.username.clone(),
    };
    validate_name(&username, "username")?;
    let ips: Vec<String> = b
        .ips
        .iter()
        .map(|s| canonical_ip(s))
        .collect::<Result<_, _>>()?;
    if let Some(l) = plan.device_limit
        && ips.len() > l as usize
    {
        return Err(ApiError::bad("more addresses than the device limit"));
    }
    let mut tx = st.db.begin().await?;
    check_user_cap(&mut tx, &admin, 1).await?;
    let id = insert_user(&mut tx, admin.id, &username, &plan).await?;
    for ip in &ips {
        insert_ip(&mut tx, id, ip).await?;
    }
    tx.commit().await?;
    st.kick();
    out(&st, &admin, id).await
}

#[derive(Deserialize)]
pub struct BulkCreate {
    #[serde(flatten)]
    base: UserCreate,
    /// 1-500 users named `{prefix}{start..}{suffix}`; `base.username` is the prefix.
    count: u32,
    #[serde(default = "one_u32")]
    start: u32,
    #[serde(default)]
    suffix: String,
}

fn one_u32() -> u32 {
    1
}

/// Creates numbered users from one plan. Returns their names and links.
pub async fn bulk_create(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Json(b): Json<BulkCreate>,
) -> ApiResult<Json<serde_json::Value>> {
    admin.require("users.create")?;
    admin.require("users.bulk")?;
    if !(1..=500).contains(&b.count) {
        return Err(ApiError::bad("count must be 1-500"));
    }
    if !b.base.ips.is_empty() {
        return Err(ApiError::bad("addresses cannot be shared between users"));
    }
    let (plan, tpl) = b.base.plan(&st, &admin).await?;
    let (pre, suf) = match &tpl {
        Some(t) => (
            format!("{}{}", t.username_prefix, b.base.username),
            format!("{}{}", b.suffix, t.username_suffix),
        ),
        None => (b.base.username.clone(), b.suffix.clone()),
    };
    let last = b.start as u64 + b.count as u64 - 1;
    let width = last.to_string().len().max(2);
    let names: Vec<String> = (b.start as u64..=last)
        .map(|n| format!("{pre}{n:0width$}{suf}"))
        .collect();
    for n in &names {
        validate_name(n, "username")?;
    }
    let taken: Vec<(String,)> =
        sqlx::query_as("SELECT username FROM users WHERE username = ANY($1) ORDER BY username")
            .bind(&names)
            .fetch_all(&st.db)
            .await?;
    if let Some((first,)) = taken.first() {
        return Err(ApiError::Conflict(format!(
            "{first} already exists{}",
            if taken.len() > 1 {
                format!(" (and {} more)", taken.len() - 1)
            } else {
                String::new()
            }
        )));
    }
    let mut tx = st.db.begin().await?;
    check_user_cap(&mut tx, &admin, names.len() as i64).await?;
    let mut ids = Vec::with_capacity(names.len());
    for n in &names {
        ids.push(insert_user(&mut tx, admin.id, n, &plan).await?);
    }
    tx.commit().await?;
    st.kick();
    let rows: Vec<(i64, String, String)> =
        sqlx::query_as("SELECT id, username, sub_token FROM users WHERE id = ANY($1) ORDER BY id")
            .bind(&ids)
            .fetch_all(&st.db)
            .await?;
    let users: Vec<_> = rows
        .into_iter()
        .map(|(id, username, tok)| {
            json!({ "id": id, "username": username,
                    "subscription_url": format!("{}/sub/{tok}", st.public_url) })
        })
        .collect();
    Ok(Json(json!({ "created": users.len(), "users": users })))
}

// ------------------------------------------------------------------ editing

#[derive(Deserialize)]
pub struct UserModify {
    status: Option<String>,
    #[serde(default, deserialize_with = "double")]
    template_id: Option<Option<i64>>,
    #[serde(default, deserialize_with = "double")]
    profile_id: Option<Option<i64>>,
    #[serde(default, deserialize_with = "double")]
    node_ids: Option<Option<Vec<i64>>>,
    #[serde(default, deserialize_with = "double")]
    data_limit: Option<Option<i64>>,
    #[serde(default, deserialize_with = "double")]
    expire_at: Option<Option<DateTime<Utc>>>,
    #[serde(default, deserialize_with = "double")]
    on_hold_duration_secs: Option<Option<i64>>,
    #[serde(default, deserialize_with = "double")]
    on_hold_timeout: Option<Option<DateTime<Utc>>>,
    reset_strategy: Option<String>,
    #[serde(default, deserialize_with = "double")]
    device_limit: Option<Option<i32>>,
    #[serde(default, deserialize_with = "double")]
    next_plan: Option<Option<NextPlan>>,
    #[serde(default, deserialize_with = "double")]
    auto_delete_days: Option<Option<i32>>,
    note: Option<String>,
}

pub async fn modify(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
    Json(b): Json<UserModify>,
) -> ApiResult<Json<UserOut>> {
    admin.require("users.update")?;
    let u = one(&st, &admin, id).await?;
    let mut p = Plan {
        status: u.status.clone(),
        profile_id: u.profile_id,
        node_ids: u.node_ids.clone(),
        template_id: u.template_id,
        data_limit: u.data_limit,
        expire_at: u.expire_at,
        on_hold_duration_secs: u.on_hold_duration_secs,
        on_hold_timeout: u.on_hold_timeout,
        reset_strategy: u.reset_strategy.clone(),
        device_limit: u.device_limit,
        next_plan: u.next_plan.clone().map(|j| j.0),
        auto_delete_days: u.auto_delete_days,
        note: u.note.clone(),
    };
    let mut check = Check::default();
    // Applying a template replaces the plan; later fields in the body still win.
    let applying_template = matches!(b.template_id, Some(Some(_)));
    if let Some(Some(tid)) = b.template_id {
        let t = templates::usable(&st, &admin, tid).await?;
        p.apply_template(&t);
    } else if let Some(None) = b.template_id {
        p.template_id = None;
    }
    if let Some(s) = b.status
        && s != u.status
    {
        if !SETTABLE_STATUS.contains(&s.as_str()) {
            return Err(ApiError::bad("status must be active, disabled or on_hold"));
        }
        check.on_hold = s == "on_hold";
        p.status = s;
    }
    if let Some(v) = b.profile_id {
        check.profile_id = Some(v);
        p.profile_id = v;
    }
    if let Some(v) = b.node_ids {
        p.node_ids = check_nodes(&st, scope_nodes(&admin, v)).await?;
    } else if applying_template {
        p.node_ids = check_nodes(&st, scope_nodes(&admin, p.node_ids.take())).await?;
    }
    let nodes_changed = p.node_ids != u.node_ids;
    if nodes_changed {
        check.node_ids = Some(p.node_ids.as_deref());
    }
    if let Some(v) = b.data_limit {
        if v != u.data_limit {
            check.data_limit = Some(v);
        }
        p.data_limit = v;
    }
    if let Some(v) = b.expire_at {
        if v != u.expire_at {
            check.expire_at = Some(v);
        }
        p.expire_at = v;
    }
    if let Some(v) = b.on_hold_duration_secs {
        if v != u.on_hold_duration_secs {
            check.on_hold_secs = Some(v);
            check.on_hold = check.on_hold || p.status == "on_hold";
        }
        p.on_hold_duration_secs = v;
    }
    if let Some(v) = b.on_hold_timeout {
        p.on_hold_timeout = v;
    }
    if let Some(v) = b.reset_strategy {
        p.reset_strategy = v;
    }
    if p.reset_strategy != u.reset_strategy {
        check.reset_strategy = Some(&p.reset_strategy);
    }
    if let Some(v) = b.device_limit {
        if v != u.device_limit {
            check.device_limit = Some(v);
        }
        p.device_limit = v;
    }
    if let Some(v) = b.next_plan {
        check.next_plan = v.is_some();
        p.next_plan = resolve_next_plan(&st, &admin, v).await?;
    }
    if let Some(v) = b.auto_delete_days {
        p.auto_delete_days = v;
    }
    if let Some(v) = b.note {
        p.note = v;
    }
    if p.status != "on_hold" {
        p.on_hold_timeout = None;
    }
    // Limited and expired are set by the engine and kept until it changes them.
    let mut v = p.clone();
    if !SETTABLE_STATUS.contains(&v.status.as_str()) {
        v.status = "active".into();
    }
    v.validate()?;
    if applying_template {
        // The template was allowed for this admin; only extras are checked.
        check_role(
            &admin,
            &Check {
                next_plan: check.next_plan,
                node_ids: check.node_ids,
                ..Default::default()
            },
        )?;
    } else {
        check_role(&admin, &check)?;
    }
    let status = p.status.clone();
    sqlx::query(
        "UPDATE users SET status = $2, profile_id = $3, template_id = $4, data_limit = $5, expire_at = $6,
                          on_hold_duration_secs = $7, on_hold_timeout = $8, reset_strategy = $9,
                          device_limit = $10, next_plan = $11, auto_delete_days = $12, note = $13,
                          node_ids = $14, edited_at = now()
         WHERE id = $1",
    )
    .bind(id)
    .bind(&status)
    .bind(p.profile_id)
    .bind(p.template_id)
    .bind(p.data_limit)
    .bind(p.expire_at)
    .bind(p.on_hold_duration_secs)
    .bind(p.on_hold_timeout)
    .bind(&p.reset_strategy)
    .bind(p.device_limit)
    .bind(p.next_plan.map(SqlJson))
    .bind(p.auto_delete_days)
    .bind(&p.note)
    .bind(&p.node_ids)
    .execute(&st.db)
    .await?;
    // Limited/expired users whose limits were raised come back on the next evaluation.
    crate::sync::evaluate_statuses(&st.db).await?;
    st.kick();
    out(&st, &admin, id).await
}

pub async fn remove(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
) -> ApiResult<Json<serde_json::Value>> {
    admin.require("users.delete")?;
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
    admin.require("users.reset_usage")?;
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
    out(&st, &admin, id).await
}

pub async fn revoke_sub(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
) -> ApiResult<Json<UserOut>> {
    admin.require("users.revoke_sub")?;
    one(&st, &admin, id).await?;
    sqlx::query("UPDATE users SET sub_token = $2, dns_token = $3 WHERE id = $1")
        .bind(id)
        .bind(random_token(16))
        .bind(random_token(12))
        .execute(&st.db)
        .await?;
    st.kick();
    out(&st, &admin, id).await
}

#[derive(Deserialize)]
pub struct OwnerBody {
    admin_id: i64,
}

pub async fn set_owner(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
    Json(b): Json<OwnerBody>,
) -> ApiResult<Json<UserOut>> {
    admin.require("users.set_owner")?;
    one(&st, &admin, id).await?;
    move_users(&st, &[id], b.admin_id).await?;
    st.kick();
    // A reseller who gave the user away can no longer see them.
    if !admin.is_sudo && b.admin_id != admin.id {
        return Err(ApiError::NotFound);
    }
    out(&st, &admin, id).await
}

async fn move_users(st: &AppState, ids: &[i64], to: i64) -> ApiResult<u64> {
    let mut tx = st.db.begin().await?;
    let target: Option<(Option<i32>, i64)> = sqlx::query_as(
        "SELECT a.max_users, (SELECT count(*) FROM users WHERE admin_id = a.id)
         FROM admins a WHERE a.id = $1 FOR UPDATE",
    )
    .bind(to)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((max, count)) = target else {
        return Err(ApiError::bad("that admin does not exist"));
    };
    let (moving,): (i64,) = sqlx::query_as(
        "SELECT count(*) FROM users WHERE id = ANY($1) AND admin_id IS DISTINCT FROM $2",
    )
    .bind(ids)
    .bind(to)
    .fetch_one(&mut *tx)
    .await?;
    if max.is_some_and(|m| count + moving > m as i64) {
        return Err(ApiError::bad("that admin has no room for these users"));
    }
    let r = sqlx::query("UPDATE users SET admin_id = $2 WHERE id = ANY($1)")
        .bind(ids)
        .bind(to)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(r.rows_affected())
}

// ------------------------------------------------------------------ bulk

#[derive(Deserialize)]
pub struct Bulk {
    /// Exactly these users, or every user matching `filter`.
    ids: Option<Vec<i64>>,
    filter: Option<Filter>,
    /// delete, disable, enable, reset_usage, revoke_sub, extend, add_data,
    /// set_profile, set_owner, set_template, set_nodes
    action: String,
    days: Option<i32>,
    bytes: Option<i64>,
    #[serde(default, deserialize_with = "double")]
    profile_id: Option<Option<i64>>,
    admin_id: Option<i64>,
    template_id: Option<i64>,
    /// For set_nodes: `null` gives every server.
    #[serde(default, deserialize_with = "double")]
    node_ids: Option<Option<Vec<i64>>>,
}

/// The ids a bulk action covers, limited to what the caller may see.
async fn resolve_ids(st: &AppState, admin: &AuthAdmin, b: &Bulk) -> ApiResult<Vec<i64>> {
    let rows: Vec<(i64,)> = match (&b.ids, &b.filter) {
        (Some(ids), _) => {
            sqlx::query_as(
                "SELECT id FROM users WHERE id = ANY($1) AND ($2::bigint IS NULL OR admin_id = $2)",
            )
            .bind(ids)
            .bind(admin.owner_scope())
            .fetch_all(&st.db)
            .await?
        }
        (None, Some(f)) => {
            bind_filter(
                sqlx::query_as(&format!("SELECT id FROM users {FILTER_SQL}")),
                admin,
                f,
            )
            .fetch_all(&st.db)
            .await?
        }
        (None, None) => return Err(ApiError::bad("choose users by ids or by filter")),
    };
    Ok(rows.into_iter().map(|(i,)| i).collect())
}

pub async fn bulk(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Json(b): Json<Bulk>,
) -> ApiResult<Json<serde_json::Value>> {
    admin.require("users.bulk")?;
    let ids = resolve_ids(&st, &admin, &b).await?;
    if ids.is_empty() {
        return Ok(Json(json!({ "affected": 0 })));
    }
    let run = |sql: &'static str| sqlx::query(sql).bind(&ids);
    let affected = match b.action.as_str() {
        "delete" => {
            admin.require("users.delete")?;
            run("DELETE FROM users WHERE id = ANY($1)")
                .execute(&st.db)
                .await?
                .rows_affected()
        }
        "disable" => {
            admin.require("users.update")?;
            run("UPDATE users SET status = 'disabled' WHERE id = ANY($1) AND status <> 'disabled'")
                .execute(&st.db)
                .await?
                .rows_affected()
        }
        "enable" => {
            admin.require("users.update")?;
            // The engine moves them on to limited/expired if that is what they are.
            run("UPDATE users SET status = 'active' WHERE id = ANY($1) AND status = 'disabled'")
                .execute(&st.db)
                .await?
                .rows_affected()
        }
        "reset_usage" => {
            admin.require("users.reset_usage")?;
            run("UPDATE users SET used_bytes = 0, last_reset_at = now(),
                        status = CASE WHEN status = 'limited' THEN 'active' ELSE status END
                 WHERE id = ANY($1)")
            .execute(&st.db)
            .await?
            .rows_affected()
        }
        "revoke_sub" => {
            admin.require("users.revoke_sub")?;
            revoke_each(&st, &ids).await?
        }
        "extend" => {
            admin.require("users.update")?;
            let d = b.days.filter(|d| *d != 0 && d.abs() <= 3650).ok_or_else(|| {
                ApiError::bad("days must be between -3650 and 3650, not zero")
            })?;
            if let Some(max) = admin.limits.expire_days_max.filter(|_| !admin.is_sudo) {
                let (over,): (i64,) = sqlx::query_as(
                    "SELECT count(*) FROM users WHERE id = ANY($1) AND expire_at IS NOT NULL
                       AND GREATEST(expire_at, now()) + make_interval(days => $2) > now() + make_interval(days => $3)",
                )
                .bind(&ids)
                .bind(d)
                .bind(max)
                .fetch_one(&st.db)
                .await?;
                if over > 0 {
                    return Err(ApiError::bad(format!(
                        "{over} of these users would pass the {max}-day limit of your role"
                    )));
                }
            }
            sqlx::query(
                "UPDATE users SET
                     expire_at = CASE WHEN expire_at IS NULL THEN NULL
                                      WHEN $2 > 0 THEN GREATEST(expire_at, now()) + make_interval(days => $2)
                                      ELSE expire_at + make_interval(days => $2) END,
                     on_hold_duration_secs = CASE WHEN status = 'on_hold' AND on_hold_duration_secs IS NOT NULL
                                      THEN GREATEST(on_hold_duration_secs + $2::bigint * 86400, 86400)
                                      ELSE on_hold_duration_secs END
                 WHERE id = ANY($1) AND (expire_at IS NOT NULL OR status = 'on_hold')",
            )
            .bind(&ids)
            .bind(d)
            .execute(&st.db)
            .await?
            .rows_affected()
        }
        "add_data" => {
            admin.require("users.update")?;
            let by = b
                .bytes
                .filter(|v| *v != 0)
                .ok_or_else(|| ApiError::bad("bytes must not be zero"))?;
            if let Some(max) = admin.limits.data_limit_max.filter(|_| !admin.is_sudo) {
                let (over,): (i64,) = sqlx::query_as(
                    "SELECT count(*) FROM users WHERE id = ANY($1) AND data_limit IS NOT NULL AND data_limit + $2 > $3",
                )
                .bind(&ids)
                .bind(by)
                .bind(max)
                .fetch_one(&st.db)
                .await?;
                if over > 0 {
                    return Err(ApiError::bad(format!(
                        "{over} of these users would pass the data limit of your role"
                    )));
                }
            }
            sqlx::query(
                "UPDATE users SET data_limit = GREATEST(data_limit + $2, 0)
                 WHERE id = ANY($1) AND data_limit IS NOT NULL",
            )
            .bind(&ids)
            .bind(by)
            .execute(&st.db)
            .await?
            .rows_affected()
        }
        "set_profile" => {
            admin.require("users.update")?;
            let p = b
                .profile_id
                .ok_or_else(|| ApiError::bad("choose a profile"))?;
            check_role(
                &admin,
                &Check {
                    profile_id: Some(p),
                    ..Default::default()
                },
            )?;
            sqlx::query("UPDATE users SET profile_id = $2 WHERE id = ANY($1)")
                .bind(&ids)
                .bind(p)
                .execute(&st.db)
                .await?
                .rows_affected()
        }
        "set_nodes" => {
            admin.require("users.update")?;
            let n = b
                .node_ids
                .clone()
                .ok_or_else(|| ApiError::bad("choose the servers"))?;
            let n = check_nodes(&st, scope_nodes(&admin, n)).await?;
            check_role(
                &admin,
                &Check {
                    node_ids: Some(n.as_deref()),
                    ..Default::default()
                },
            )?;
            sqlx::query("UPDATE users SET node_ids = $2 WHERE id = ANY($1)")
                .bind(&ids)
                .bind(&n)
                .execute(&st.db)
                .await?
                .rows_affected()
        }
        "set_owner" => {
            admin.require("users.set_owner")?;
            let to = b.admin_id.ok_or_else(|| ApiError::bad("choose an admin"))?;
            move_users(&st, &ids, to).await?
        }
        "set_template" => {
            admin.require("users.update")?;
            let tid = b
                .template_id
                .ok_or_else(|| ApiError::bad("choose a template"))?;
            let t = templates::usable(&st, &admin, tid).await?;
            let expire = t
                .duration_days
                .filter(|_| !t.start_on_first_use)
                .map(|d| Utc::now() + Duration::days(d as i64));
            sqlx::query(
                "UPDATE users SET template_id = $2, data_limit = $3, used_bytes = 0, last_reset_at = now(),
                     expire_at = $4, reset_strategy = $5, device_limit = $6,
                     profile_id = COALESCE($7, profile_id),
                     node_ids = CASE WHEN $10::bigint[] IS NULL THEN node_ids ELSE $10 END,
                     on_hold_duration_secs = CASE WHEN $8 THEN $9::bigint * 86400 ELSE NULL END,
                     status = CASE WHEN status = 'disabled' THEN 'disabled'
                                   WHEN $8 THEN 'on_hold' ELSE 'active' END
                 WHERE id = ANY($1)",
            )
            .bind(&ids)
            .bind(t.id)
            .bind(t.data_limit)
            .bind(expire)
            .bind(&t.reset_strategy)
            .bind(t.device_limit)
            .bind(t.profile_id)
            .bind(t.start_on_first_use && t.duration_days.is_some())
            .bind(t.duration_days.map(|d| d as i64))
            .bind(&t.node_ids)
            .execute(&st.db)
            .await?
            .rows_affected()
        }
        _ => return Err(ApiError::bad("unknown action")),
    };
    crate::sync::evaluate_statuses(&st.db).await?;
    st.kick();
    Ok(Json(json!({ "affected": affected })))
}

/// New links for each user; tokens come from the panel's random source.
async fn revoke_each(st: &AppState, ids: &[i64]) -> ApiResult<u64> {
    let mut tx = st.db.begin().await?;
    for id in ids {
        sqlx::query("UPDATE users SET sub_token = $2, dns_token = $3 WHERE id = $1")
            .bind(id)
            .bind(random_token(16))
            .bind(random_token(12))
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(ids.len() as u64)
}

// ------------------------------------------------------------------ usage

#[derive(Deserialize)]
pub struct UsageQuery {
    days: Option<i32>,
}

/// Daily traffic of one user, zero-filled, plus a split by node.
pub async fn usage(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
    Query(q): Query<UsageQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    one(&st, &admin, id).await?;
    let days = q.days.unwrap_or(30).clamp(1, 365);
    let rows: Vec<(chrono::NaiveDate, i64, i64)> = sqlx::query_as(
        "SELECT d::date, COALESCE(sum(ud.up), 0)::bigint, COALESCE(sum(ud.down), 0)::bigint
         FROM generate_series(current_date - ($2 - 1), current_date, interval '1 day') AS d
         LEFT JOIN usage_daily ud ON ud.day = d::date AND ud.user_id = $1
         GROUP BY d ORDER BY d",
    )
    .bind(id)
    .bind(days)
    .fetch_all(&st.db)
    .await?;
    let nodes: Vec<(Option<i64>, Option<String>, i64)> = sqlx::query_as(
        "SELECT ud.node_id, n.name, (sum(ud.up) + sum(ud.down))::bigint
         FROM usage_daily ud LEFT JOIN nodes n ON n.id = ud.node_id
         WHERE ud.user_id = $1 AND ud.day > current_date - $2
         GROUP BY ud.node_id, n.name ORDER BY 3 DESC",
    )
    .bind(id)
    .bind(days)
    .fetch_all(&st.db)
    .await?;
    Ok(Json(json!({
        "days": days,
        "points": rows.into_iter().map(|(day, up, down)| json!({ "day": day, "up": up, "down": down })).collect::<Vec<_>>(),
        "nodes": nodes.into_iter().map(|(id, name, bytes)| json!({ "node_id": id, "name": name.unwrap_or_else(|| "Removed node".into()), "bytes": bytes })).collect::<Vec<_>>(),
    })))
}

// ------------------------------------------------------------------ addresses and devices

#[derive(Deserialize)]
pub struct IpBody {
    ip: String,
}

/// Addresses plus token devices count against the device limit.
pub async fn devices_in_use(
    tx: &mut Transaction<'_, Postgres>,
    user: i64,
    except_ip: Option<&str>,
) -> ApiResult<i64> {
    let (n,): (i64,) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM user_ips WHERE user_id = $1 AND ip IS DISTINCT FROM $2)
              + (SELECT count(*) FROM user_devices WHERE user_id = $1)",
    )
    .bind(user)
    .bind(except_ip)
    .fetch_one(&mut **tx)
    .await?;
    Ok(n)
}

pub async fn add_ip(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
    Json(b): Json<IpBody>,
) -> ApiResult<Json<UserOut>> {
    admin.require("users.update")?;
    let u = one(&st, &admin, id).await?;
    let ip = canonical_ip(&b.ip)?;
    let mut tx = st.db.begin().await?;
    if let Some(limit) = u.device_limit
        && devices_in_use(&mut tx, id, Some(&ip)).await? >= limit as i64
    {
        return Err(ApiError::Conflict("device limit reached".into()));
    }
    insert_ip(&mut tx, id, &ip).await?;
    tx.commit().await?;
    st.kick();
    out(&st, &admin, id).await
}

pub async fn remove_ip(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path((id, ip)): Path<(i64, String)>,
) -> ApiResult<Json<UserOut>> {
    admin.require("users.update")?;
    one(&st, &admin, id).await?;
    let ip = canonical_ip(&ip)?;
    sqlx::query("DELETE FROM user_ips WHERE user_id = $1 AND ip = $2")
        .bind(id)
        .bind(&ip)
        .execute(&st.db)
        .await?;
    st.kick();
    out(&st, &admin, id).await
}

#[derive(Deserialize)]
pub struct DeviceBody {
    name: String,
}

/// A device that sends DNS over HTTPS or TLS with its own token.
pub async fn add_device(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path(id): Path<i64>,
    Json(b): Json<DeviceBody>,
) -> ApiResult<Json<UserOut>> {
    admin.require("users.update")?;
    let u = one(&st, &admin, id).await?;
    create_device(&st, &u, &b.name).await?;
    st.kick();
    out(&st, &admin, id).await
}

/// One user by id, without any ownership check (for the subscription portal).
pub async fn load_for_device(st: &AppState, id: i64) -> ApiResult<UserRow> {
    Ok(sqlx::query_as(&format!("SELECT {COLS} FROM users WHERE id = $1"))
        .bind(id)
        .fetch_one(&st.db)
        .await?)
}

/// Adds a device; returns its id, name and token.
pub async fn create_device(st: &AppState, u: &UserRow, name: &str) -> ApiResult<(i64, String, String)> {
    let name = name.trim();
    if name.is_empty() || name.len() > 40 {
        return Err(ApiError::bad("device name must be 1-40 characters"));
    }
    let mut tx = st.db.begin().await?;
    if let Some(limit) = u.device_limit
        && devices_in_use(&mut tx, u.id, None).await? >= limit as i64
    {
        return Err(ApiError::Conflict("device limit reached".into()));
    }
    // Lowercase hex: the token is also the first label of a DoT hostname.
    let row: (i64, String, String) = sqlx::query_as(
        "INSERT INTO user_devices (user_id, name, token) VALUES ($1, $2, $3) RETURNING id, name, token",
    )
    .bind(u.id)
    .bind(name)
    .bind(random_token(10))
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(row)
}

pub async fn remove_device(
    State(st): State<AppState>,
    admin: AuthAdmin,
    Path((id, device)): Path<(i64, i64)>,
) -> ApiResult<Json<UserOut>> {
    admin.require("users.update")?;
    one(&st, &admin, id).await?;
    sqlx::query("DELETE FROM user_devices WHERE user_id = $1 AND id = $2")
        .bind(id)
        .bind(device)
        .execute(&st.db)
        .await?;
    st.kick();
    out(&st, &admin, id).await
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

#[cfg(test)]
mod server_tests {
    use super::*;
    use crate::auth::RoleLimits;

    fn reseller(allowed: Option<Vec<i64>>) -> AuthAdmin {
        AuthAdmin {
            id: 7,
            is_sudo: false,
            permissions: HashMap::new(),
            limits: RoleLimits {
                allowed_node_ids: allowed,
                ..Default::default()
            },
            via_api_key: false,
        }
    }

    fn check(a: &AuthAdmin, n: Option<&[i64]>) -> bool {
        check_role(
            a,
            &Check {
                node_ids: Some(n),
                ..Default::default()
            },
        )
        .is_ok()
    }

    #[test]
    fn role_limits_servers() {
        let open = reseller(None);
        assert!(check(&open, None));
        assert!(check(&open, Some(&[1, 2, 3])));

        let eu = reseller(Some(vec![1, 2]));
        assert!(check(&eu, Some(&[1])));
        assert!(check(&eu, Some(&[1, 2])));
        assert!(!check(&eu, Some(&[1, 3])));
        assert!(!check(&eu, None), "every server is more than the role allows");
        // "Every server" becomes the role's own list before checking.
        assert_eq!(scope_nodes(&eu, None), Some(vec![1, 2]));
        assert_eq!(scope_nodes(&eu, Some(vec![2])), Some(vec![2]));
        assert_eq!(scope_nodes(&open, None), None);
    }
}
