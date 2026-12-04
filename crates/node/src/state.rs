//! The node's live view of its config: compiled for fast lookups, swapped
//! atomically when the panel pushes a new snapshot, persisted to disk.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::Context;
use arc_swap::ArcSwap;
use smartdns_shared::{BlockMode, NodeConfig};

use crate::matcher::Matcher;

pub struct Compiled {
    pub config: NodeConfig,
    pub public_ipv4: Option<Ipv4Addr>,
    pub public_ipv6: Option<Ipv6Addr>,
    by_ip: HashMap<IpAddr, (i64, i64)>,
    by_token: HashMap<String, (i64, i64)>,
    profiles: HashMap<i64, Matcher>,
    empty: Matcher,
}

/// Who is asking, and which rules apply to them.
pub struct Client<'a> {
    /// `None` for an anonymous client in public mode.
    pub user: Option<i64>,
    pub matcher: &'a Matcher,
}

impl Compiled {
    pub fn new(config: NodeConfig, fallback_v4: Option<Ipv4Addr>) -> Self {
        let mut by_ip = HashMap::new();
        let mut by_token = HashMap::new();
        for u in &config.users {
            for ip in &u.ips {
                by_ip.insert(ip.to_canonical(), (u.id, u.profile));
            }
            for t in &u.tokens {
                by_token.insert(t.clone(), (u.id, u.profile));
            }
        }
        let profiles = config
            .profiles
            .iter()
            .map(|p| (p.id, Matcher::new(&p.rules)))
            .collect();
        Self {
            public_ipv4: config.public_ipv4.or(fallback_v4),
            public_ipv6: config.public_ipv6,
            config,
            by_ip,
            by_token,
            profiles,
            empty: Matcher::default(),
        }
    }

    fn matcher(&self, profile: i64) -> &Matcher {
        self.profiles.get(&profile).unwrap_or(&self.empty)
    }

    pub fn client_by_ip(&self, ip: IpAddr) -> Option<Client<'_>> {
        if let Some(&(user, profile)) = self.by_ip.get(&ip.to_canonical()) {
            return Some(Client {
                user: Some(user),
                matcher: self.matcher(profile),
            });
        }
        self.anonymous()
    }

    #[allow(dead_code)] // used by DoH/DoT token identity (phase 2)
    pub fn client_by_token(&self, token: &str) -> Option<Client<'_>> {
        self.by_token.get(token).map(|&(user, profile)| Client {
            user: Some(user),
            matcher: self.matcher(profile),
        })
    }

    fn anonymous(&self) -> Option<Client<'_>> {
        if !self.config.public_mode {
            return None;
        }
        let matcher = self
            .config
            .default_profile
            .map(|p| self.matcher(p))
            .unwrap_or(&self.empty);
        Some(Client {
            user: None,
            matcher,
        })
    }

    pub fn block_mode(&self) -> BlockMode {
        self.config.block_mode
    }
}

pub struct State {
    current: ArcSwap<Compiled>,
    path: PathBuf,
    fallback_v4: Option<Ipv4Addr>,
}

impl State {
    /// Loads the persisted snapshot (or `static_config`, or an empty default).
    pub fn load(
        data_dir: &Path,
        static_config: Option<&Path>,
        fallback_v4: Option<Ipv4Addr>,
    ) -> anyhow::Result<Self> {
        let path = data_dir.join("state.json");
        let src = static_config
            .map(Path::to_path_buf)
            .unwrap_or_else(|| path.clone());
        let config = if src.exists() {
            let raw = std::fs::read(&src).with_context(|| format!("reading {}", src.display()))?;
            serde_json::from_slice(&raw).with_context(|| format!("parsing {}", src.display()))?
        } else {
            NodeConfig::default()
        };
        Ok(Self {
            current: ArcSwap::from_pointee(Compiled::new(config, fallback_v4)),
            path,
            fallback_v4,
        })
    }

    pub fn get(&self) -> arc_swap::Guard<Arc<Compiled>> {
        self.current.load()
    }

    /// Persists, then swaps in, a new snapshot.
    pub fn apply(&self, config: NodeConfig) -> anyhow::Result<()> {
        let raw = serde_json::to_vec(&config)?;
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, raw)?;
        std::fs::rename(&tmp, &self.path)?;
        self.current
            .store(Arc::new(Compiled::new(config, self.fallback_v4)));
        Ok(())
    }
}
