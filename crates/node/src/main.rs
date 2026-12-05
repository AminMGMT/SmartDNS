//! smartdns-node: the data plane. Answers DNS, relays TLS/HTTP for proxied
//! names, and takes its config from the panel.

mod api;
mod cache;
mod dns;
mod doh;
mod logs;
mod matcher;
mod relay;
mod state;
mod stats;
mod upstream;

use std::net::{Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::Arc;

use clap::{Parser, Subcommand};
use tokio::sync::Semaphore;

use crate::cache::Cache;
use crate::state::State;
use crate::stats::{Stats, Usage};

#[derive(Parser)]
#[command(
    name = "smartdns-node",
    version,
    about = "SmartDNS node (DNS + SNI relay)"
)]
struct Cli {
    /// Where the node keeps its secret, certificate and last config.
    #[arg(
        long,
        env = "SMARTDNS_DATA_DIR",
        default_value = "/var/lib/smartdns-node",
        global = true
    )]
    data_dir: PathBuf,

    #[command(subcommand)]
    cmd: Option<Cmd>,

    #[command(flatten)]
    run: RunArgs,
}

#[derive(clap::Args)]
struct RunArgs {
    #[arg(long, env = "SMARTDNS_DNS_LISTEN", default_value = "0.0.0.0:53")]
    dns_listen: SocketAddr,
    #[arg(long, env = "SMARTDNS_HTTP_LISTEN", default_value = "0.0.0.0:80")]
    http_listen: SocketAddr,
    #[arg(long, env = "SMARTDNS_TLS_LISTEN", default_value = "0.0.0.0:443")]
    tls_listen: SocketAddr,
    #[arg(long, env = "SMARTDNS_API_LISTEN", default_value = "0.0.0.0:62051")]
    api_listen: SocketAddr,
    /// Public IPv4 to answer for proxied names when the panel has not set one.
    #[arg(long, env = "SMARTDNS_PUBLIC_IPV4")]
    public_ipv4: Option<Ipv4Addr>,
    /// Serve from this config file instead of the panel (standalone/testing).
    #[arg(long, env = "SMARTDNS_STATIC_CONFIG")]
    static_config: Option<PathBuf>,
    #[arg(long, env = "SMARTDNS_CACHE_SIZE", default_value_t = 50_000)]
    cache_size: usize,
    #[arg(long, env = "SMARTDNS_MAX_RELAYS", default_value_t = 4096)]
    max_relays: usize,
    /// DNS over TLS. Needs dns.crt and dns.key in the data dir (a certificate
    /// for the node's DNS hostname and its wildcard, e.g. *.dns.example.com).
    #[arg(long, env = "SMARTDNS_DOT_LISTEN", default_value = "0.0.0.0:853")]
    dot_listen: SocketAddr,
}

#[derive(Subcommand)]
enum Cmd {
    /// Run the node (default).
    Run,
    /// Print what the panel needs to add this node: secret and certificate fingerprint.
    Info,
}

pub struct Ctx {
    pub state: State,
    pub cache: Cache,
    pub stats: Stats,
    pub usage: Usage,
    pub relay_slots: Arc<Semaphore>,
    pub logs: logs::LogRing,
    /// TLS for DNS over HTTPS/TLS, when the operator supplied a certificate.
    pub dns_tls: Option<Arc<rustls::ServerConfig>>,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    use tracing_subscriber::layer::SubscriberExt;
    use tracing_subscriber::util::SubscriberInitExt;
    let log_ring = logs::LogRing::default();
    tracing_subscriber::registry()
        .with(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .with(tracing_subscriber::fmt::layer())
        .with(log_ring.clone())
        .init();
    // ring is enough for the panel↔node API; it keeps the musl build free of cmake.
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();

    let cli = Cli::parse();
    let identity = api::Identity::load_or_create(&cli.data_dir)?;

    if let Some(Cmd::Info) = cli.cmd {
        println!("secret:      {}", identity.secret);
        println!("fingerprint: {}", identity.fingerprint);
        return Ok(());
    }

    let a = cli.run;
    let state = State::load(&cli.data_dir, a.static_config.as_deref(), a.public_ipv4)?;
    tracing::info!(
        "loaded config version {} ({} users, {} profiles)",
        state.get().config.version,
        state.get().config.users.len(),
        state.get().config.profiles.len()
    );
    tracing::info!("node certificate fingerprint {}", identity.fingerprint);

    let ctx = Arc::new(Ctx {
        state,
        cache: Cache::new(a.cache_size, 30, 86_400),
        stats: Stats::default(),
        usage: Usage::new(),
        relay_slots: Arc::new(Semaphore::new(a.max_relays)),
        logs: log_ring,
        dns_tls: doh::load_tls(&cli.data_dir)?,
    });

    let mut tasks = tokio::task::JoinSet::new();
    tasks.spawn(dns::serve_udp(ctx.clone(), a.dns_listen));
    tasks.spawn(dns::serve_tcp(ctx.clone(), a.dns_listen));
    tasks.spawn(relay::serve(ctx.clone(), a.tls_listen, relay::Kind::Tls));
    tasks.spawn(relay::serve(ctx.clone(), a.http_listen, relay::Kind::Http));
    if ctx.dns_tls.is_some() {
        tasks.spawn(doh::serve_dot(ctx.clone(), a.dot_listen));
    }
    if a.static_config.is_none() {
        let c = ctx.clone();
        tasks.spawn(async move { api::serve(c, a.api_listen, &identity).await });
    }

    tokio::select! {
        Some(res) = tasks.join_next() => {
            match res {
                Ok(Err(e)) => anyhow::bail!("listener failed: {e:#}"),
                Err(e) => anyhow::bail!("listener panicked: {e}"),
                Ok(Ok(())) => {}
            }
        }
        _ = tokio::signal::ctrl_c() => tracing::info!("shutting down"),
    }
    Ok(())
}
