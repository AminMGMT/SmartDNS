//! The sync engine (docs/ARCHITECTURE.md §6.4): evaluates user statuses, builds
//! the node snapshot, pushes it to nodes that are behind, and collects usage.

use std::collections::HashMap;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::Arc;
use std::time::Duration;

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
}

struct Engine {
    db: PgPool,
    version: u64,
    last_hash: Option<String>,
    /// Per node: (client key, client). Rebuilt when address/secret/fingerprint change.
    clients: HashMap<i64, (String, Arc<NodeClient>)>,
    /// Per node: (version, node-specific hash) last pushed successfully.
    pushed: HashMap<i64, (u64, String)>,
}

pub async fn run(db: PgPool, notify: Arc<Notify>, interval: Duration) {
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
        evaluate_statuses(&self.db).await?;

        let mut common = build_snapshot(&self.db).await?;
        let hash = hex::encode(Sha256::digest(serde_json::to_vec(&common)?));
        if self.last_hash.as_deref() != Some(&hash) {
            self.version += 1;
            db::set_setting(&self.db, "config_version", &self.version).await?;
            self.last_hash = Some(hash);
            tracing::info!(
                "config version {} ({} users)",
                self.version,
                common.users.len()
            );
        }
        common.version = self.version;
        let common = Arc::new(common);

        let nodes: Vec<NodeRow> = sqlx::query_as(
            "SELECT id, name, api_address, secret, fingerprint, public_ipv4, public_ipv6, usage_coefficient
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
            let node_hash = format!("{:?}|{:?}", n.public_ipv4, n.public_ipv6);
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
                Ok((status, pushed, usage)) => {
                    if pushed {
                        self.pushed.insert(n.id, (self.version, node_hash));
                    }
                    let applied = if pushed {
                        self.version
                    } else {
                        status.config_version
                    };
                    set_node_status(
                        &self.db,
                        n.id,
                        "connected",
                        None,
                        Some(applied),
                        Some(&status.node_version),
                    )
                    .await?;
                    if let Err(e) = apply_usage(&self.db, &n, usage).await {
                        tracing::error!("usage from node {}: {e:#}", n.name);
                    }
                }
                Err(e) => {
                    tracing::warn!("node {}: {e:#}", n.name);
                    self.pushed.remove(&n.id);
                    set_node_status(&self.db, n.id, "error", Some(&format!("{e:#}")), None, None)
                        .await?;
                }
            }
        }
        Ok(())
    }
}

async fn sync_node(
    client: &NodeClient,
    n: &NodeRow,
    common: &NodeConfig,
    node_hash: &str,
    already: Option<(u64, String)>,
) -> anyhow::Result<(smartdns_shared::NodeStatus, bool, UsageReport)> {
    let status = client.status().await?;
    let up_to_date = status.config_version == common.version
        && already
            .as_ref()
            .is_some_and(|(v, h)| *v == common.version && h == node_hash);
    let mut pushed = false;
    if !up_to_date {
        let mut cfg = common.clone();
        cfg.public_ipv4 = n
            .public_ipv4
            .as_deref()
            .and_then(|s| s.parse::<Ipv4Addr>().ok());
        cfg.public_ipv6 = n
            .public_ipv6
            .as_deref()
            .and_then(|s| s.parse::<Ipv6Addr>().ok());
        client.push_config(&cfg).await?;
        pushed = true;
        tracing::info!("pushed config version {} to node {}", cfg.version, n.name);
    }
    let usage = client.usage().await?;
    Ok((status, pushed, usage))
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

/// Periodic resets, expiry, data limits, and recovery when an admin raised a limit.
pub async fn evaluate_statuses(db: &PgPool) -> anyhow::Result<()> {
    let mut tx = db.begin().await?;
    for q in [
        "UPDATE users SET used_bytes = 0, last_reset_at = now(),
                status = CASE WHEN status = 'limited' THEN 'active' ELSE status END
         WHERE reset_strategy <> 'no_reset'
           AND last_reset_at + CASE reset_strategy WHEN 'day' THEN interval '1 day'
                                                   WHEN 'week' THEN interval '7 days'
                                                   WHEN 'month' THEN interval '1 month'
                                                   ELSE interval '1 year' END <= now()",
        "UPDATE users SET status = 'active'
         WHERE status IN ('limited', 'expired')
           AND (data_limit IS NULL OR used_bytes < data_limit)
           AND (expire_at IS NULL OR expire_at > now())",
        "UPDATE users SET status = 'expired'
         WHERE status IN ('active', 'limited') AND expire_at IS NOT NULL AND expire_at <= now()",
        "UPDATE users SET status = 'limited'
         WHERE status = 'active' AND data_limit IS NOT NULL AND used_bytes >= data_limit",
    ] {
        sqlx::query(q).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct SnapUser {
    id: i64,
    profile_id: Option<i64>,
    ips: Vec<String>,
    dns_token: String,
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

/// The snapshot every node shares (version and public IPs are filled in later).
pub async fn build_snapshot(db: &PgPool) -> anyhow::Result<NodeConfig> {
    let defaults = db::node_defaults(db).await?;
    let fallback_profile = defaults.default_profile.unwrap_or(0);

    let users: Vec<SnapUser> = sqlx::query_as(
        "WITH over_cap AS (
             SELECT a.id FROM admins a JOIN users x ON x.admin_id = a.id
             WHERE a.max_data_bytes IS NOT NULL
             GROUP BY a.id, a.max_data_bytes
             HAVING sum(x.lifetime_used_bytes) >= a.max_data_bytes
         )
         SELECT u.id, u.profile_id, u.dns_token,
                COALESCE(array_agg(ui.ip ORDER BY ui.ip) FILTER (WHERE ui.ip IS NOT NULL), '{}') AS ips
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

    let users = users
        .into_iter()
        .map(|u| NodeUser {
            id: u.id,
            profile: u.profile_id.unwrap_or(fallback_profile),
            ips: u.ips.iter().filter_map(|s| s.parse().ok()).collect(),
            tokens: vec![u.dns_token],
        })
        .collect();

    Ok(NodeConfig {
        version: 0,
        public_ipv4: None,
        public_ipv6: None,
        upstreams: defaults.upstreams,
        public_mode: defaults.public_mode,
        default_profile: defaults.default_profile,
        block_mode: defaults.block_mode,
        profiles,
        users,
    })
}

/// Adds what each user used since the last report (docs/ARCHITECTURE.md §5.3).
async fn apply_usage(db: &PgPool, n: &NodeRow, rep: UsageReport) -> anyhow::Result<()> {
    if rep.users.is_empty() {
        return Ok(());
    }
    let mut tx = db.begin().await?;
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
        let charged = ((du + dd) as f64 * n.usage_coefficient).round() as i64;
        sqlx::query(
            "UPDATE users SET used_bytes = used_bytes + $2,
                              lifetime_used_bytes = lifetime_used_bytes + $2,
                              online_at = now(),
                              expire_at = CASE WHEN status = 'on_hold' AND on_hold_duration_secs IS NOT NULL
                                               THEN now() + make_interval(secs => on_hold_duration_secs::double precision)
                                               ELSE expire_at END,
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
    tx.commit().await?;
    Ok(())
}
