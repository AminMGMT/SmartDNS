//! The sync engine (docs/ARCHITECTURE.md §6.4): evaluates user statuses, builds
//! the node snapshot, pushes it to nodes that are behind, and collects usage.

use std::collections::HashMap;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::Arc;
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};
use smartdns_shared::{NodeConfig, NodeUser, Profile, Rule, RuleAction, UsageReport};
use sqlx::PgPool;
use tokio::sync::Notify;

use crate::db;
use crate::node_client::NodeClient;

#[derive(sqlx::FromRow, Clone)]
struct NodeRow {
    id: i64,
    name: String,
    api_address: String,
    secret: String,
    fingerprint: String,
    public_ipv4: Option<String>,
    public_ipv6: Option<String>,
    usage_coefficient: f64,
    data_limit: Option<i64>,
    used_bytes: i64,
    dns_domain: Option<String>,
}

impl NodeRow {
    fn over_limit(&self) -> bool {
        self.data_limit.is_some_and(|l| self.used_bytes >= l)
    }
}

struct Engine {
    db: PgPool,
    version: u64,
    last_hash: Option<String>,
    /// Per node: (client key, client). Rebuilt when address/secret/fingerprint change.
    clients: HashMap<i64, (String, Arc<NodeClient>)>,
    /// Per node: (version, node-specific hash) last pushed successfully.
    pushed: HashMap<i64, (u64, String)>,
    /// Per node: (epoch, dns queries, cache hits, when) from the previous status, for rates.
    last_counts: HashMap<i64, (String, u64, u64, Instant)>,
    last_retention: Option<Instant>,
    /// Nodes an admin asked to reconnect: their client is rebuilt on the next tick.
    reconnect: Arc<std::sync::Mutex<Vec<i64>>>,
}

/// Lets request handlers ask the engine to drop a node's connection state.
#[derive(Clone, Default)]
pub struct Control {
    reconnect: Arc<std::sync::Mutex<Vec<i64>>>,
}

impl Control {
    pub fn reconnect(&self, node: i64) {
        self.reconnect.lock().unwrap().push(node);
    }
}

pub async fn run(db: PgPool, notify: Arc<Notify>, interval: Duration, control: Control) {
    let version = db::get_setting::<u64>(&db, "config_version")
        .await
        .ok()
        .flatten()
        .unwrap_or(0);
    let mut e = Engine {
        db,
        version,
        last_hash: None,
        clients: HashMap::new(),
        pushed: HashMap::new(),
        last_counts: HashMap::new(),
        last_retention: None,
        reconnect: control.reconnect.clone(),
    };
    loop {
        if let Err(err) = e.tick().await {
            tracing::error!("sync: {err:#}");
        }
        tokio::select! {
            _ = tokio::time::sleep(interval) => {}
            _ = notify.notified() => {}
        }
    }
}

impl Engine {
    async fn tick(&mut self) -> anyhow::Result<()> {
        reset_nodes(&self.db).await?;
        evaluate_statuses(&self.db).await?;
        if self
            .last_retention
            .is_none_or(|t| t.elapsed() > Duration::from_secs(3600))
        {
            self.last_retention = Some(Instant::now());
            if let Err(e) = retention(&self.db).await {
                tracing::warn!("cleanup: {e:#}");
            }
        }
        let health: db::HealthSettings = db::setting_or_default(&self.db, "health").await?;
        for id in std::mem::take(&mut *self.reconnect.lock().unwrap()) {
            self.clients.remove(&id);
            self.pushed.remove(&id);
            self.last_counts.remove(&id);
        }

        let mut common = build_snapshot(&self.db).await?;
        let hash = hex::encode(Sha256::digest(serde_json::to_vec(&common)?));
        if self.last_hash.as_deref() != Some(&hash) {
            self.version += 1;
            db::set_setting(&self.db, "config_version", &self.version).await?;
            self.last_hash = Some(hash);
            tracing::info!(
                "config version {} ({} users)",
                self.version,
                common.config.users.len()
            );
        }
        common.config.version = self.version;
        let common = Arc::new(common);

        let nodes: Vec<NodeRow> = sqlx::query_as(
            "SELECT id, name, api_address, secret, fingerprint, public_ipv4, public_ipv6, usage_coefficient,
                    data_limit, used_bytes, dns_domain
             FROM nodes WHERE NOT disabled ORDER BY id",
        )
        .fetch_all(&self.db)
        .await?;
        self.clients
            .retain(|id, _| nodes.iter().any(|n| n.id == *id));
        self.pushed
            .retain(|id, _| nodes.iter().any(|n| n.id == *id));

        let mut set = tokio::task::JoinSet::new();
        for n in &nodes {
            let key = format!("{}|{}|{}", n.api_address, n.secret, n.fingerprint);
            let client = match self.clients.get(&n.id) {
                Some((k, c)) if *k == key => c.clone(),
                _ => match NodeClient::new(&n.api_address, &n.secret, &n.fingerprint) {
                    Ok(c) => {
                        let c = Arc::new(c);
                        self.clients.insert(n.id, (key, c.clone()));
                        c
                    }
                    Err(e) => {
                        set_node_status(
                            &self.db,
                            n.id,
                            "error",
                            Some(&format!("{e:#}")),
                            None,
                            None,
                        )
                        .await?;
                        continue;
                    }
                },
            };
            let node_hash = format!(
                "{:?}|{:?}|{:?}|{}",
                n.public_ipv4,
                n.public_ipv6,
                n.dns_domain,
                n.over_limit()
            );
            let already = self.pushed.get(&n.id).cloned();
            let (n, common) = (n.clone(), common.clone());
            set.spawn(async move {
                let res = sync_node(&client, &n, &common, &node_hash, already).await;
                (n, node_hash, res)
            });
        }

        while let Some(joined) = set.join_next().await {
            let Ok((n, node_hash, res)) = joined else {
                continue;
            };
            match res {
                Ok((status, pushed, usage, latency_ms)) => {
                    let stats = self.live_stats(n.id, &status, latency_ms);
                    sqlx::query("UPDATE nodes SET stats = $2 WHERE id = $1")
                        .bind(n.id)
                        .bind(&stats)
                        .execute(&self.db)
                        .await?;
                    if let Err(e) = record_history(&self.db, n.id, &stats, &status).await {
                        tracing::warn!("stats history for {}: {e:#}", n.name);
                    }
                    if pushed {
                        self.pushed.insert(n.id, (self.version, node_hash));
                    }
                    let applied = if pushed {
                        self.version
                    } else {
                        status.config_version
                    };
                    let note = n
                        .over_limit()
                        .then_some("Data limit reached: the node refuses every user until it resets");
                    record_result(
                        &self.db,
                        n.id,
                        true,
                        note,
                        Some(applied),
                        Some(&status.node_version),
                        &health,
                    )
                    .await?;
                    if let Err(e) = apply_usage(&self.db, &n, usage).await {
                        tracing::error!("usage from node {}: {e:#}", n.name);
                    }
                }
                Err(e) => {
                    tracing::warn!("node {}: {e:#}", n.name);
                    self.pushed.remove(&n.id);
                    self.last_counts.remove(&n.id);
                    record_result(
                        &self.db,
                        n.id,
                        false,
                        Some(&describe(&e)),
                        None,
                        None,
                        &health,
                    )
                    .await?;
                }
            }
        }
        Ok(())
    }

    /// Live figures for the dashboard: per-second rates come from the difference
    /// to the previous status of the same node process (same epoch).
    fn live_stats(
        &mut self,
        id: i64,
        st: &smartdns_shared::NodeStatus,
        latency_ms: u64,
    ) -> serde_json::Value {
        let now = Instant::now();
        let (qps, hit_rate) = match self.last_counts.get(&id) {
            Some((epoch, q, h, at)) if *epoch == st.epoch && st.dns_queries >= *q => {
                let secs = now.duration_since(*at).as_secs_f64().max(0.001);
                let dq = st.dns_queries - q;
                let dh = st.cache_hits.saturating_sub(*h);
                let rate = if dq > 0 { dh as f64 / dq as f64 } else { 0.0 };
                (dq as f64 / secs, rate)
            }
            _ => (0.0, 0.0),
        };
        self.last_counts
            .insert(id, (st.epoch.clone(), st.dns_queries, st.cache_hits, now));
        serde_json::json!({
            "qps": (qps * 10.0).round() / 10.0,
            "cache_hit_rate": (hit_rate * 1000.0).round() / 1000.0,
            "dns_queries": st.dns_queries,
            "dns_refused": st.dns_refused,
            "cache_hits": st.cache_hits,
            "relay_active": st.relay_active,
            "relay_total": st.relay_total,
            "uptime_secs": st.uptime_secs,
            "users": st.users,
            "latency_ms": latency_ms,
            "system": st.system,
        })
    }
}

async fn sync_node(
    client: &NodeClient,
    n: &NodeRow,
    common: &Snapshot,
    node_hash: &str,
    already: Option<(u64, String)>,
) -> anyhow::Result<(smartdns_shared::NodeStatus, bool, UsageReport, u64)> {
    let started = Instant::now();
    let status = client.status().await?;
    let latency_ms = started.elapsed().as_millis() as u64;
    let version = common.config.version;
    let up_to_date = status.config_version == version
        && already
            .as_ref()
            .is_some_and(|(v, h)| *v == version && h == node_hash);
    let mut pushed = false;
    if !up_to_date {
        let mut cfg = common.for_node(n.id);
        cfg.public_ipv4 = n
            .public_ipv4
            .as_deref()
            .and_then(|s| s.parse::<Ipv4Addr>().ok());
        cfg.public_ipv6 = n
            .public_ipv6
            .as_deref()
            .and_then(|s| s.parse::<Ipv6Addr>().ok());
        cfg.dns_domain = n.dns_domain.clone();
        if n.over_limit() {
            // Out of data: the node keeps running but answers nobody.
            cfg.users.clear();
            cfg.public_mode = false;
        }
        client.push_config(&cfg).await?;
        pushed = true;
        tracing::info!("pushed config version {} to node {}", cfg.version, n.name);
    }
    let usage = client.usage().await?;
    Ok((status, pushed, usage, latency_ms))
}

async fn set_node_status(
    db: &PgPool,
    id: i64,
    status: &str,
    message: Option<&str>,
    applied: Option<u64>,
    node_version: Option<&str>,
) -> anyhow::Result<()> {
    sqlx::query(
        "UPDATE nodes SET status = $2, message = $3,
             applied_version = COALESCE($4, applied_version),
             node_version = COALESCE($5, node_version),
             last_seen_at = CASE WHEN $2 = 'connected' THEN now() ELSE last_seen_at END
         WHERE id = $1",
    )
    .bind(id)
    .bind(status)
    .bind(message)
    .bind(applied.map(|v| v as i64))
    .bind(node_version)
    .execute(db)
    .await?;
    Ok(())
}

/// Counts good and failed checks; a node changes state only after the
/// thresholds in the health settings.
async fn record_result(
    db: &PgPool,
    id: i64,
    ok: bool,
    message: Option<&str>,
    applied: Option<u64>,
    node_version: Option<&str>,
    h: &db::HealthSettings,
) -> anyhow::Result<()> {
    sqlx::query(
        "UPDATE nodes SET
             fail_count = CASE WHEN $2 THEN 0 ELSE fail_count + 1 END,
             ok_count = CASE WHEN $2 THEN ok_count + 1 ELSE 0 END,
             status = CASE
                 WHEN $2 AND status = 'error' AND ok_count + 1 < $6 THEN 'error'
                 WHEN $2 THEN 'connected'
                 WHEN fail_count + 1 >= $7 THEN 'error'
                 ELSE status END,
             message = $3,
             applied_version = COALESCE($4, applied_version),
             node_version = COALESCE($5, node_version),
             last_seen_at = CASE WHEN $2 THEN now() ELSE last_seen_at END
         WHERE id = $1",
    )
    .bind(id)
    .bind(ok)
    .bind(message)
    .bind(applied.map(|v| v as i64))
    .bind(node_version)
    .bind(h.recover_threshold.max(1))
    .bind(h.fail_threshold.max(1))
    .execute(db)
    .await?;
    Ok(())
}

/// One row per node per minute for the statistics page; later ticks in the
/// same minute overwrite it.
async fn record_history(
    db: &PgPool,
    id: i64,
    stats: &serde_json::Value,
    st: &smartdns_shared::NodeStatus,
) -> anyhow::Result<()> {
    let sys = st.system.as_ref();
    sqlx::query(
        "INSERT INTO node_stats_history (node_id, at, qps, cache_hit_rate, refused, relay_active, latency_ms,
                                         cpu, mem_used, mem_total)
         VALUES ($1, date_trunc('minute', now()), $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (node_id, at) DO UPDATE SET
             qps = EXCLUDED.qps, cache_hit_rate = EXCLUDED.cache_hit_rate, refused = EXCLUDED.refused,
             relay_active = EXCLUDED.relay_active, latency_ms = EXCLUDED.latency_ms, cpu = EXCLUDED.cpu,
             mem_used = EXCLUDED.mem_used, mem_total = EXCLUDED.mem_total",
    )
    .bind(id)
    .bind(stats["qps"].as_f64().unwrap_or(0.0) as f32)
    .bind(stats["cache_hit_rate"].as_f64().unwrap_or(0.0) as f32)
    .bind(st.dns_refused as i64)
    .bind(st.relay_active as i32)
    .bind(stats["latency_ms"].as_i64().unwrap_or(0) as i32)
    .bind(sys.map(|s| s.cpu_percent))
    .bind(sys.map(|s| s.mem_used as i64))
    .bind(sys.map(|s| s.mem_total as i64))
    .execute(db)
    .await?;
    Ok(())
}

/// Periodic resets, next plans, on-hold timeouts, expiry, data limits, recovery
/// when an admin raised a limit, and auto-delete.
pub async fn evaluate_statuses(db: &PgPool) -> anyhow::Result<()> {
    let cleanup: db::CleanupSettings = db::setting_or_default(db, "cleanup").await?;
    let mut tx = db.begin().await?;
    for q in [
        // Periodic data resets.
        "UPDATE users SET used_bytes = 0, last_reset_at = now(),
                status = CASE WHEN status = 'limited' THEN 'active' ELSE status END
         WHERE reset_strategy <> 'no_reset'
           AND last_reset_at + CASE reset_strategy WHEN 'day' THEN interval '1 day'
                                                   WHEN 'week' THEN interval '7 days'
                                                   WHEN 'month' THEN interval '1 month'
                                                   ELSE interval '1 year' END <= now()",
        // On-hold accounts that were never used start when their timeout passes.
        "UPDATE users SET status = 'active',
                expire_at = now() + make_interval(secs => on_hold_duration_secs::double precision),
                on_hold_timeout = NULL
         WHERE status = 'on_hold' AND on_hold_timeout IS NOT NULL AND on_hold_timeout <= now()
           AND on_hold_duration_secs IS NOT NULL",
        // A plan that ran out switches to the next one, once.
        "UPDATE users SET
             data_limit = CASE WHEN next_plan->>'data_limit' IS NULL THEN NULL
                               ELSE (next_plan->>'data_limit')::bigint
                                    + CASE WHEN COALESCE((next_plan->>'add_remaining')::boolean, false)
                                                AND data_limit IS NOT NULL
                                           THEN GREATEST(data_limit - used_bytes, 0) ELSE 0 END END,
             used_bytes = 0, last_reset_at = now(),
             expire_at = CASE WHEN next_plan->>'duration_days' IS NULL THEN NULL
                              ELSE now() + make_interval(days => (next_plan->>'duration_days')::int) END,
             template_id = COALESCE((next_plan->>'template_id')::bigint, template_id),
             status = 'active',
             next_plan = NULL
         WHERE next_plan IS NOT NULL AND status IN ('active', 'limited', 'expired')
           AND ((expire_at IS NOT NULL AND expire_at <= now())
                OR (data_limit IS NOT NULL AND used_bytes >= data_limit))",
        "UPDATE users SET status = 'active'
         WHERE status IN ('limited', 'expired')
           AND (data_limit IS NULL OR used_bytes < data_limit)
           AND (expire_at IS NULL OR expire_at > now())",
        "UPDATE users SET status = 'expired'
         WHERE status IN ('active', 'limited') AND expire_at IS NOT NULL AND expire_at <= now()",
        "UPDATE users SET status = 'limited'
         WHERE status = 'active' AND data_limit IS NOT NULL AND used_bytes >= data_limit",
        // Per-user auto-delete.
        "DELETE FROM users
         WHERE auto_delete_days IS NOT NULL AND status IN ('expired', 'limited')
           AND status_changed_at + make_interval(days => auto_delete_days) <= now()",
    ] {
        sqlx::query(q).execute(&mut *tx).await?;
    }
    if let Some(days) = cleanup.delete_expired_after_days {
        sqlx::query(
            "DELETE FROM users
             WHERE auto_delete_days IS NULL
               AND (status = 'expired' OR ($2 AND status = 'limited'))
               AND status_changed_at + make_interval(days => $1) <= now()",
        )
        .bind(days)
        .bind(cleanup.include_limited)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Old rows the cleanup settings say to drop. Runs about once an hour.
async fn retention(db: &PgPool) -> anyhow::Result<()> {
    let c: db::CleanupSettings = db::setting_or_default(db, "cleanup").await?;
    if let Some(days) = c.usage_retention_days {
        sqlx::query("DELETE FROM usage_daily WHERE day < current_date - $1")
            .bind(days)
            .execute(db)
            .await?;
    }
    sqlx::query("DELETE FROM node_stats_history WHERE at < now() - make_interval(days => $1)")
        .bind(c.node_stats_retention_days.max(1))
        .execute(db)
        .await?;
    Ok(())
}

/// Node traffic resets on the node's own schedule.
async fn reset_nodes(db: &PgPool) -> anyhow::Result<()> {
    sqlx::query(
        "UPDATE nodes SET used_bytes = 0, last_reset_at = now()
         WHERE reset_strategy <> 'no_reset'
           AND last_reset_at + CASE reset_strategy WHEN 'day' THEN interval '1 day'
                                                   WHEN 'week' THEN interval '7 days'
                                                   WHEN 'month' THEN interval '1 month'
                                                   ELSE interval '1 year' END <= now()",
    )
    .execute(db)
    .await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct SnapUser {
    id: i64,
    profile_id: Option<i64>,
    node_ids: Option<Vec<i64>>,
    ips: Vec<String>,
    dns_token: String,
    device_tokens: Vec<String>,
}

#[derive(sqlx::FromRow)]
struct SnapProfile {
    id: i64,
    rules: sqlx::types::Json<Vec<Rule>>,
}

#[derive(sqlx::FromRow)]
struct SnapService {
    profile_id: i64,
    action: String,
    domains: Vec<String>,
}

/// The config every node starts from, plus which users are limited to some nodes.
#[derive(serde::Serialize)]
pub struct Snapshot {
    pub config: NodeConfig,
    /// user id → the only nodes that user may use. Users not listed may use every node.
    pub only: std::collections::BTreeMap<i64, Vec<i64>>,
}

impl Snapshot {
    /// The config for one node: the shared one without users it does not serve.
    fn for_node(&self, node: i64) -> NodeConfig {
        let mut cfg = self.config.clone();
        if !self.only.is_empty() {
            cfg.users
                .retain(|u| self.only.get(&u.id).is_none_or(|n| n.contains(&node)));
        }
        cfg
    }
}

/// The snapshot every node shares (version and public IPs are filled in later).
pub async fn build_snapshot(db: &PgPool) -> anyhow::Result<Snapshot> {
    let defaults = db::node_defaults(db).await?;
    let fallback_profile = defaults.default_profile.unwrap_or(0);

    let users: Vec<SnapUser> = sqlx::query_as(
        "WITH over_cap AS (
             SELECT a.id FROM admins a JOIN users x ON x.admin_id = a.id
             WHERE a.max_data_bytes IS NOT NULL
             GROUP BY a.id, a.max_data_bytes, a.used_offset
             HAVING sum(x.lifetime_used_bytes) - a.used_offset >= a.max_data_bytes
         )
         SELECT u.id, u.profile_id, u.node_ids, u.dns_token,
                COALESCE(array_agg(ui.ip ORDER BY ui.ip) FILTER (WHERE ui.ip IS NOT NULL), '{}') AS ips,
                COALESCE((SELECT array_agg(d.token ORDER BY d.id) FROM user_devices d WHERE d.user_id = u.id), '{}')
                    AS device_tokens
         FROM users u
         LEFT JOIN admins a ON a.id = u.admin_id
         LEFT JOIN user_ips ui ON ui.user_id = u.id
         WHERE u.status IN ('active', 'on_hold')
           AND (u.admin_id IS NULL OR (NOT a.disabled AND u.admin_id NOT IN (SELECT id FROM over_cap)))
         GROUP BY u.id
         ORDER BY u.id",
    )
    .fetch_all(db)
    .await?;

    let profiles: Vec<SnapProfile> = sqlx::query_as("SELECT id, rules FROM profiles ORDER BY id")
        .fetch_all(db)
        .await?;
    let services: Vec<SnapService> = sqlx::query_as(
        "SELECT ps.profile_id, ps.action, s.domains
         FROM profile_services ps JOIN services s ON s.id = ps.service_id
         ORDER BY ps.profile_id,
                  CASE ps.action WHEN 'proxy' THEN 0 WHEN 'block' THEN 1 ELSE 2 END,
                  s.id",
    )
    .fetch_all(db)
    .await?;

    let mut by_profile: HashMap<i64, Vec<Rule>> = HashMap::new();
    for s in services {
        let action = match s.action.as_str() {
            "proxy" => RuleAction::Proxy,
            "block" => RuleAction::Block,
            _ => RuleAction::Direct,
        };
        let rules = by_profile.entry(s.profile_id).or_default();
        rules.extend(s.domains.into_iter().map(|d| Rule {
            pattern: d,
            action: action.clone(),
        }));
    }
    let profiles = profiles
        .into_iter()
        .map(|p| {
            // Services first, custom rules last: for the same pattern, the later wins.
            let mut rules = by_profile.remove(&p.id).unwrap_or_default();
            rules.extend(p.rules.0);
            Profile { id: p.id, rules }
        })
        .collect();

    let only = users
        .iter()
        .filter_map(|u| u.node_ids.clone().map(|n| (u.id, n)))
        .collect();
    let users = users
        .into_iter()
        .map(|u| NodeUser {
            id: u.id,
            profile: u.profile_id.unwrap_or(fallback_profile),
            ips: u.ips.iter().filter_map(|s| s.parse().ok()).collect(),
            tokens: std::iter::once(u.dns_token)
                .chain(u.device_tokens)
                .collect(),
        })
        .collect();

    let config = NodeConfig {
        version: 0,
        public_ipv4: None,
        public_ipv6: None,
        upstreams: defaults.upstreams,
        public_mode: defaults.public_mode,
        default_profile: defaults.default_profile,
        block_mode: defaults.block_mode,
        profiles,
        users,
        dns_domain: None,
    };
    Ok(Snapshot { config, only })
}

/// Adds what each user used since the last report (docs/ARCHITECTURE.md §5.3).
async fn apply_usage(db: &PgPool, n: &NodeRow, rep: UsageReport) -> anyhow::Result<()> {
    if rep.users.is_empty() {
        return Ok(());
    }
    let mut tx = db.begin().await?;
    let mut node_total: i64 = 0;
    let cursors: Vec<(i64, String, i64, i64)> =
        sqlx::query_as("SELECT user_id, epoch, up, down FROM node_usage_cursor WHERE node_id = $1")
            .bind(n.id)
            .fetch_all(&mut *tx)
            .await?;
    let cursors: HashMap<i64, (String, u64, u64)> = cursors
        .into_iter()
        .map(|(u, e, up, down)| (u, (e, up as u64, down as u64)))
        .collect();

    for (uid, t) in rep.users {
        let (du, dd, same_epoch) = match cursors.get(&uid) {
            Some((e, up, down)) if *e == rep.epoch => {
                (t.up.saturating_sub(*up), t.down.saturating_sub(*down), true)
            }
            _ => (t.up, t.down, false),
        };
        if du == 0 && dd == 0 && same_epoch {
            continue;
        }
        sqlx::query(
            "INSERT INTO node_usage_cursor (node_id, user_id, epoch, up, down) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (node_id, user_id) DO UPDATE SET epoch = $3, up = $4, down = $5",
        )
        .bind(n.id)
        .bind(uid)
        .bind(&rep.epoch)
        .bind(t.up as i64)
        .bind(t.down as i64)
        .execute(&mut *tx)
        .await?;
        if du == 0 && dd == 0 {
            continue;
        }
        node_total += (du + dd) as i64;
        let charged = ((du + dd) as f64 * n.usage_coefficient).round() as i64;
        sqlx::query(
            "UPDATE users SET used_bytes = used_bytes + $2,
                              lifetime_used_bytes = lifetime_used_bytes + $2,
                              online_at = now(),
                              expire_at = CASE WHEN status = 'on_hold' AND on_hold_duration_secs IS NOT NULL
                                               THEN now() + make_interval(secs => on_hold_duration_secs::double precision)
                                               ELSE expire_at END,
                              on_hold_timeout = CASE WHEN status = 'on_hold' THEN NULL ELSE on_hold_timeout END,
                              status = CASE WHEN status = 'on_hold' THEN 'active' ELSE status END
             WHERE id = $1",
        )
        .bind(uid)
        .bind(charged)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "INSERT INTO usage_daily (user_id, node_id, day, up, down)
             SELECT $1, $2, current_date, $3, $4 WHERE EXISTS (SELECT 1 FROM users WHERE id = $1)
             ON CONFLICT (user_id, node_id, day)
             DO UPDATE SET up = usage_daily.up + EXCLUDED.up, down = usage_daily.down + EXCLUDED.down",
        )
        .bind(uid)
        .bind(n.id)
        .bind(du as i64)
        .bind(dd as i64)
        .execute(&mut *tx)
        .await?;
    }
    if node_total > 0 {
        sqlx::query("UPDATE nodes SET used_bytes = used_bytes + $2 WHERE id = $1")
            .bind(n.id)
            .bind(node_total)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// A short reason for the dashboard, from the innermost useful error.
fn describe(e: &anyhow::Error) -> String {
    for cause in e.chain() {
        if let Some(r) = cause.downcast_ref::<reqwest::Error>() {
            if r.is_timeout() {
                return "No answer from the node API (timed out)".into();
            }
            if let Some(code) = r.status() {
                return match code.as_u16() {
                    401 | 403 => "The node rejected the secret".into(),
                    c => format!("The node API answered HTTP {c}"),
                };
            }
        }
        if let Some(io) = cause.downcast_ref::<std::io::Error>() {
            return match io.kind() {
                std::io::ErrorKind::ConnectionRefused => {
                    "Connection refused: is the node running and port 62051 open?".into()
                }
                std::io::ErrorKind::TimedOut => "No answer from the node API (timed out)".into(),
                _ => format!("Cannot reach the node: {io}"),
            };
        }
    }
    let root = e.root_cause().to_string();
    if root.contains("fingerprint") {
        "The node certificate does not match the saved fingerprint".into()
    } else {
        root
    }
}
