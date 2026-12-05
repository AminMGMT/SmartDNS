//! Node API for the panel: HTTPS with a self-signed certificate (pinned by the
//! panel) and a bearer secret. See docs/ARCHITECTURE.md §5.4.

use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;

use anyhow::Context;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::middleware::{self, Next};
use axum::response::Response;
use axum::routing::{get, put};
use axum::{Json, Router};
use axum_server::tls_rustls::RustlsConfig;
use sha2::{Digest, Sha256};
use smartdns_shared::{ConfigApplied, NodeConfig, NodeStatus, UsageReport};

use crate::Ctx;

pub struct Identity {
    pub secret: String,
    pub cert_pem: String,
    pub key_pem: String,
    /// Hex SHA-256 of the certificate's DER encoding.
    pub fingerprint: String,
}

impl Identity {
    /// Loads the node's secret and certificate from `dir`, creating them on first run.
    pub fn load_or_create(dir: &Path) -> anyhow::Result<Self> {
        std::fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
        let (secret_p, cert_p, key_p) = (
            dir.join("secret"),
            dir.join("node.crt"),
            dir.join("node.key"),
        );
        if !secret_p.exists() {
            let s: [u8; 32] = rand::random();
            write_private(&secret_p, hex::encode(s).as_bytes())?;
        }
        if !cert_p.exists() || !key_p.exists() {
            let ck = rcgen::generate_simple_self_signed(vec!["smartdns-node".to_string()])?;
            write_private(&key_p, ck.key_pair.serialize_pem().as_bytes())?;
            std::fs::write(&cert_p, ck.cert.pem())?;
        }
        let secret = std::fs::read_to_string(&secret_p)?.trim().to_string();
        let cert_pem = std::fs::read_to_string(&cert_p)?;
        let key_pem = std::fs::read_to_string(&key_p)?;
        let fingerprint = fingerprint_pem(&cert_pem)?;
        Ok(Self {
            secret,
            cert_pem,
            key_pem,
            fingerprint,
        })
    }
}

fn write_private(p: &Path, data: &[u8]) -> anyhow::Result<()> {
    std::fs::write(p, data)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

fn fingerprint_pem(pem: &str) -> anyhow::Result<String> {
    let b64: String = pem.lines().filter(|l| !l.starts_with("-----")).collect();
    let der = base64_decode(&b64).context("bad certificate PEM")?;
    Ok(hex::encode(Sha256::digest(der)))
}

fn base64_decode(s: &str) -> Option<Vec<u8>> {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in s.bytes().filter(|c| !c.is_ascii_whitespace() && *c != b'=') {
        let v = T.iter().position(|&t| t == c)? as u32;
        acc = (acc << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}

pub async fn serve(ctx: Arc<Ctx>, addr: SocketAddr, id: &Identity) -> anyhow::Result<()> {
    let tls = RustlsConfig::from_pem(
        id.cert_pem.clone().into_bytes(),
        id.key_pem.clone().into_bytes(),
    )
    .await?;
    let secret: Arc<str> = id.secret.clone().into();
    let app = Router::new()
        .route("/v1/status", get(status))
        .route("/v1/config", put(apply_config))
        .route("/v1/usage", get(usage))
        .route("/v1/logs", get(logs))
        .layer(middleware::from_fn(move |req, next| {
            auth(secret.clone(), req, next)
        }))
        .with_state(ctx);
    tracing::info!("node api listening on https://{addr}");
    axum_server::bind_rustls(addr, tls)
        .serve(app.into_make_service())
        .await?;
    Ok(())
}

async fn auth(secret: Arc<str>, req: Request, next: Next) -> Result<Response, StatusCode> {
    let given = req
        .headers()
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or("");
    if constant_eq(given.as_bytes(), secret.as_bytes()) {
        Ok(next.run(req).await)
    } else {
        Err(StatusCode::UNAUTHORIZED)
    }
}

fn constant_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

async fn status(State(ctx): State<Arc<Ctx>>) -> Json<NodeStatus> {
    let st = ctx.state.get();
    let s = &ctx.stats;
    Json(NodeStatus {
        node_version: env!("CARGO_PKG_VERSION").into(),
        epoch: ctx.usage.epoch.clone(),
        uptime_secs: ctx.usage.started.elapsed().as_secs(),
        config_version: st.config.version,
        users: st.config.users.len(),
        dns_queries: s.dns_queries.load(Ordering::Relaxed),
        dns_refused: s.dns_refused.load(Ordering::Relaxed),
        cache_hits: s.cache_hits.load(Ordering::Relaxed),
        relay_active: s.relay_active.load(Ordering::Relaxed),
        relay_total: s.relay_total.load(Ordering::Relaxed),
        system: smartdns_shared::sys::read(),
    })
}

async fn apply_config(
    State(ctx): State<Arc<Ctx>>,
    Json(cfg): Json<NodeConfig>,
) -> Result<Json<ConfigApplied>, (StatusCode, String)> {
    let version = cfg.version;
    ctx.state
        .apply(cfg)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    tracing::info!("applied config version {version}");
    Ok(Json(ConfigApplied {
        config_version: version,
    }))
}

#[derive(serde::Deserialize)]
struct LogsQuery {
    #[serde(default)]
    after: u64,
}

async fn logs(
    State(ctx): State<Arc<Ctx>>,
    axum::extract::Query(q): axum::extract::Query<LogsQuery>,
) -> Json<Vec<smartdns_shared::LogLine>> {
    Json(ctx.logs.after(q.after))
}

async fn usage(State(ctx): State<Arc<Ctx>>) -> Json<UsageReport> {
    Json(ctx.usage.report())
}

#[cfg(test)]
mod tests {
    #[test]
    fn b64() {
        assert_eq!(super::base64_decode("aGVsbG8=").unwrap(), b"hello");
    }
}
