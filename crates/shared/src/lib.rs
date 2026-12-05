//! Types shared by the panel and the nodes: the config snapshot the panel pushes
//! and the payloads of the node API.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use serde::{Deserialize, Serialize};

pub mod sys;
pub use sys::SystemInfo;

/// Default port of the node API.
pub const DEFAULT_NODE_API_PORT: u16 = 62051;

/// What a matching rule does with a name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RuleAction {
    /// Answer with the node's own address and relay the connection.
    Proxy,
    /// Refuse the name (0.0.0.0 / :: or NXDOMAIN, per `block_mode`).
    Block,
    /// Resolve normally, even if a broader rule says otherwise.
    Direct,
    /// Answer with a fixed address.
    Rewrite(IpAddr),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rule {
    /// A domain; the rule covers it and every subdomain.
    pub pattern: String,
    pub action: RuleAction,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Profile {
    pub id: i64,
    pub rules: Vec<Rule>,
}

/// One enabled user as the node sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NodeUser {
    pub id: i64,
    pub profile: i64,
    #[serde(default)]
    pub ips: Vec<IpAddr>,
    #[serde(default)]
    pub tokens: Vec<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BlockMode {
    #[default]
    ZeroIp,
    Nxdomain,
}

/// The full state a node serves from. Pushed by the panel, persisted by the node.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NodeConfig {
    pub version: u64,
    pub public_ipv4: Option<Ipv4Addr>,
    #[serde(default)]
    pub public_ipv6: Option<Ipv6Addr>,
    pub upstreams: Vec<String>,
    #[serde(default)]
    pub public_mode: bool,
    /// Profile for anonymous clients when `public_mode` is on.
    #[serde(default)]
    pub default_profile: Option<i64>,
    #[serde(default)]
    pub block_mode: BlockMode,
    #[serde(default)]
    pub profiles: Vec<Profile>,
    #[serde(default)]
    pub users: Vec<NodeUser>,
    /// Hostname this node serves DNS over HTTPS and TLS for; device tokens are
    /// its first label (DoT) or the path (DoH). Set per node by the panel.
    #[serde(default)]
    pub dns_domain: Option<String>,
}

impl Default for NodeConfig {
    fn default() -> Self {
        Self {
            version: 0,
            public_ipv4: None,
            public_ipv6: None,
            upstreams: vec!["1.1.1.1:53".into(), "8.8.8.8:53".into()],
            public_mode: false,
            default_profile: None,
            block_mode: BlockMode::ZeroIp,
            profiles: Vec::new(),
            users: Vec::new(),
            dns_domain: None,
        }
    }
}

/// Cumulative traffic of one user on one node since the node's process started.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Traffic {
    pub up: u64,
    pub down: u64,
}

/// `GET /v1/usage`. Counters are cumulative within `epoch`; a new epoch means the
/// node restarted and counting began again from zero.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UsageReport {
    pub epoch: String,
    pub users: HashMap<i64, Traffic>,
}

/// `GET /v1/status`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NodeStatus {
    pub node_version: String,
    pub epoch: String,
    pub uptime_secs: u64,
    pub config_version: u64,
    pub users: usize,
    pub dns_queries: u64,
    pub dns_refused: u64,
    pub cache_hits: u64,
    pub relay_active: u64,
    pub relay_total: u64,
    /// Machine figures; missing from older nodes and on systems without /proc.
    #[serde(default)]
    pub system: Option<SystemInfo>,
}

/// One line of the node's recent log, `GET /v1/logs?after=<seq>`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LogLine {
    pub seq: u64,
    /// Unix milliseconds.
    pub at: i64,
    pub level: String,
    pub message: String,
}

/// `PUT /v1/config` response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConfigApplied {
    pub config_version: u64,
}

/// Normalise a domain or pattern: lowercase, no trailing dot, no surrounding space.
pub fn normalize_domain(name: &str) -> String {
    name.trim().trim_end_matches('.').to_ascii_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rule_action_json_shape() {
        let r = Rule {
            pattern: "nas.home".into(),
            action: RuleAction::Rewrite("10.0.0.5".parse().unwrap()),
        };
        let j = serde_json::to_string(&r).unwrap();
        assert_eq!(
            j,
            r#"{"pattern":"nas.home","action":{"rewrite":"10.0.0.5"}}"#
        );
        let p: Rule = serde_json::from_str(r#"{"pattern":"x.com","action":"proxy"}"#).unwrap();
        assert_eq!(p.action, RuleAction::Proxy);
    }

    #[test]
    fn normalizes() {
        assert_eq!(normalize_domain(" Example.COM. "), "example.com");
    }
}
