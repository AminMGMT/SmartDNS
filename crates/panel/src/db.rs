//! Database setup, key/value settings and first-run seeding.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use smartdns_shared::BlockMode;
use sqlx::PgPool;

/// Settings every node gets (see `NodeConfig`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct NodeDefaults {
    pub upstreams: Vec<String>,
    #[serde(default)]
    pub block_mode: BlockMode,
    #[serde(default)]
    pub public_mode: bool,
    /// Profile for users without one, and for anonymous clients in public mode.
    #[serde(default)]
    pub default_profile: Option<i64>,
}

impl Default for NodeDefaults {
    fn default() -> Self {
        Self {
            upstreams: vec![
                "1.1.1.1:53".into(),
                "8.8.8.8:53".into(),
                "9.9.9.9:53".into(),
            ],
            block_mode: BlockMode::ZeroIp,
            public_mode: false,
            default_profile: None,
        }
    }
}

pub async fn get_setting<T: DeserializeOwned>(db: &PgPool, key: &str) -> anyhow::Result<Option<T>> {
    let v: Option<(serde_json::Value,)> =
        sqlx::query_as("SELECT value FROM settings WHERE key = $1")
            .bind(key)
            .fetch_optional(db)
            .await?;
    Ok(match v {
        Some((v,)) => Some(serde_json::from_value(v)?),
        None => None,
    })
}

pub async fn set_setting<T: Serialize>(db: &PgPool, key: &str, value: &T) -> anyhow::Result<()> {
    sqlx::query("INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2")
        .bind(key)
        .bind(serde_json::to_value(value)?)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn node_defaults(db: &PgPool) -> anyhow::Result<NodeDefaults> {
    Ok(get_setting(db, "node_defaults").await?.unwrap_or_default())
}

/// What the public subscription page shows.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct SubscriptionSettings {
    /// Shown at the top of the page and in the browser tab.
    pub title: String,
    /// Where users go for help (a website, chat link or email).
    pub support_url: Option<String>,
    /// A short notice shown above the usage, empty for none.
    pub announcement: String,
    /// Lets a user register the network they open the page from.
    pub allow_self_ip: bool,
    /// Built-in setup guides to hide, by key (`playstation`, `windows`, ...).
    pub hidden_guides: Vec<String>,
    /// Guides of your own, shown after the built-in ones.
    pub extra_guides: Vec<Guide>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Guide {
    pub title: String,
    pub steps: Vec<String>,
}

impl Default for SubscriptionSettings {
    fn default() -> Self {
        Self {
            title: "SmartDNS".into(),
            support_url: None,
            announcement: String::new(),
            allow_self_ip: true,
            hidden_guides: Vec::new(),
            extra_guides: Vec::new(),
        }
    }
}

/// Housekeeping the sync engine runs on its own.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct CleanupSettings {
    /// Delete users this many days after they expire (users with their own
    /// auto-delete setting use that instead). `None`: keep them.
    pub delete_expired_after_days: Option<i32>,
    /// Also delete users that ran out of data.
    pub include_limited: bool,
    /// Keep daily usage rows this long. `None`: forever.
    pub usage_retention_days: Option<i32>,
    /// Keep per-minute node statistics this long.
    pub node_stats_retention_days: i32,
}

impl Default for CleanupSettings {
    fn default() -> Self {
        Self {
            delete_expired_after_days: None,
            include_limited: false,
            usage_retention_days: None,
            node_stats_retention_days: 30,
        }
    }
}

/// When a node counts as down or back up.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct HealthSettings {
    /// Failed checks in a row before a node is marked down.
    pub fail_threshold: i32,
    /// Good checks in a row before a down node is marked connected again.
    pub recover_threshold: i32,
    /// A node answering slower than this is shown as slow.
    pub slow_ms: i32,
}

impl Default for HealthSettings {
    fn default() -> Self {
        Self {
            fail_threshold: 2,
            recover_threshold: 1,
            slow_ms: 800,
        }
    }
}

pub async fn setting_or_default<T: DeserializeOwned + Default>(
    db: &PgPool,
    key: &str,
) -> anyhow::Result<T> {
    Ok(get_setting(db, key).await?.unwrap_or_default())
}

/// The JWT signing secret, created on first start.
pub async fn jwt_secret(db: &PgPool) -> anyhow::Result<Vec<u8>> {
    if let Some(s) = get_setting::<String>(db, "jwt_secret").await? {
        return Ok(hex::decode(s)?);
    }
    let s: [u8; 32] = rand::random();
    set_setting(db, "jwt_secret", &hex::encode(s)).await?;
    Ok(s.to_vec())
}

/// A small starter catalog, inserted only into an empty database. Operators edit
/// it freely; it is a starting point, not a curated list.
const SEED_SERVICES: &[(&str, &str, &[&str])] = &[
    (
        "PlayStation Network",
        "gaming",
        &[
            "playstation.com",
            "playstation.net",
            "sonyentertainmentnetwork.com",
        ],
    ),
    (
        "Xbox Live",
        "gaming",
        &["xbox.com", "xboxlive.com", "xboxservices.com"],
    ),
    (
        "Epic Games",
        "gaming",
        &["epicgames.com", "epicgames.dev", "unrealengine.com"],
    ),
    (
        "Riot Games",
        "gaming",
        &["riotgames.com", "riotcdn.net", "leagueoflegends.com"],
    ),
    ("EA", "gaming", &["ea.com", "origin.com"]),
    (
        "Spotify",
        "media",
        &["spotify.com", "scdn.co", "spotifycdn.com"],
    ),
    (
        "OpenAI",
        "ai",
        &[
            "openai.com",
            "chatgpt.com",
            "oaistatic.com",
            "oaiusercontent.com",
        ],
    ),
    ("Anthropic", "ai", &["anthropic.com", "claude.ai"]),
    (
        "Google Gemini",
        "ai",
        &[
            "gemini.google.com",
            "aistudio.google.com",
            "generativelanguage.googleapis.com",
        ],
    ),
    ("Docker Hub", "developer", &["docker.io", "docker.com"]),
    (
        "Android Developers",
        "developer",
        &["developer.android.com"],
    ),
    (
        "Ads & trackers (basic)",
        "block",
        &[
            "doubleclick.net",
            "googlesyndication.com",
            "googleadservices.com",
            "adservice.google.com",
        ],
    ),
];

pub async fn seed(db: &PgPool) -> anyhow::Result<()> {
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM services")
        .fetch_one(db)
        .await?;
    if n > 0 {
        return Ok(());
    }
    let mut tx = db.begin().await?;
    let (profile_id,): (i64,) =
        sqlx::query_as("INSERT INTO profiles (name, description) VALUES ('Default', 'Starter profile') RETURNING id")
            .fetch_one(&mut *tx)
            .await?;
    for (name, category, domains) in SEED_SERVICES {
        let domains: Vec<String> = domains.iter().map(|s| s.to_string()).collect();
        let (sid,): (i64,) = sqlx::query_as(
            "INSERT INTO services (name, category, domains) VALUES ($1, $2, $3) RETURNING id",
        )
        .bind(name)
        .bind(category)
        .bind(&domains)
        .fetch_one(&mut *tx)
        .await?;
        let action = if *category == "block" {
            "block"
        } else {
            "proxy"
        };
        sqlx::query(
            "INSERT INTO profile_services (profile_id, service_id, action) VALUES ($1, $2, $3)",
        )
        .bind(profile_id)
        .bind(sid)
        .bind(action)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    let mut d = node_defaults(db).await?;
    d.default_profile = Some(profile_id);
    set_setting(db, "node_defaults", &d).await?;
    tracing::info!("seeded starter service catalog and the Default profile");
    Ok(())
}
