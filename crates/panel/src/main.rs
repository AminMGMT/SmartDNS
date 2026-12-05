//! smartdns-panel: the control plane. REST API, PostgreSQL, node sync, portal.

mod auth;
mod db;
mod error;
mod node_client;
mod routes;
mod sync;

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use clap::{Parser, Subcommand};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use tokio::sync::Notify;
use axum::extract::{Path, State};
use tower_http::cors::CorsLayer;
use tower_http::trace::TraceLayer;

#[derive(Parser)]
#[command(name = "smartdns-panel", version, about = "SmartDNS panel")]
struct Cli {
    #[arg(long, env = "DATABASE_URL")]
    database_url: String,

    #[command(subcommand)]
    cmd: Option<Cmd>,
}

#[derive(Subcommand)]
enum Cmd {
    /// Serve the API and run the sync engine (default).
    Serve(ServeArgs),
    /// Create an admin account.
    CreateAdmin {
        #[arg(long)]
        username: String,
        #[arg(long, env = "SMARTDNS_ADMIN_PASSWORD")]
        password: String,
        #[arg(long)]
        sudo: bool,
    },
}

#[derive(clap::Args, Clone)]
struct ServeArgs {
    #[arg(long, env = "PANEL_LISTEN", default_value = "0.0.0.0:8000")]
    listen: SocketAddr,
    /// Public base URL of the panel, used in subscription links.
    #[arg(long, env = "PANEL_PUBLIC_URL", default_value = "")]
    public_url: String,
    /// Trust X-Forwarded-For (only behind your own reverse proxy).
    #[arg(long, env = "PANEL_TRUST_PROXY", default_value_t = false)]
    trust_proxy: bool,
    #[arg(long, env = "SYNC_INTERVAL_SECS", default_value_t = 10)]
    sync_interval_secs: u64,
    /// Creates this sudo admin on first start when no admin exists.
    #[arg(long, env = "SUDO_USERNAME")]
    sudo_username: Option<String>,
    #[arg(long, env = "SUDO_PASSWORD")]
    sudo_password: Option<String>,
    /// Built web UI (index.html + assets).
    #[arg(
        long,
        env = "PANEL_WEB_DIR",
        default_value = "/usr/share/smartdns-panel/web"
    )]
    web_dir: std::path::PathBuf,
}

/// Reads `device=` from a query string.
fn serde_urlencoded_device(q: &str) -> Option<routes::sub::ClientQuery> {
    axum::extract::Query::<routes::sub::ClientQuery>::try_from_uri(
        &format!("/?{q}").parse().ok()?,
    )
    .ok()
    .map(|axum::extract::Query(q)| q)
}

#[derive(Clone)]
pub struct AppState {
    pub db: PgPool,
    pub jwt: Arc<auth::JwtKeys>,
    pub public_url: String,
    pub trust_proxy: bool,
    pub control: sync::Control,
    pub started: std::time::Instant,
    sync_now: Arc<Notify>,
}

impl AppState {
    /// Asks the sync engine to run now (after a change nodes should see).
    pub fn kick(&self) {
        self.sync_now.notify_one();
    }
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,sqlx=warn".into()),
        )
        .init();

    let cli = Cli::parse();
    let db = connect(&cli.database_url).await?;
    sqlx::migrate!("./migrations").run(&db).await?;

    match cli.cmd {
        Some(Cmd::CreateAdmin {
            username,
            password,
            sudo,
        }) => {
            create_admin(&db, &username, &password, sudo).await?;
            println!("admin {username} created");
            Ok(())
        }
        Some(Cmd::Serve(a)) => serve(db, a).await,
        None => serve(db, ServeArgs::parse_from_env()).await,
    }
}

impl ServeArgs {
    fn parse_from_env() -> Self {
        #[derive(Parser)]
        struct Only {
            #[command(flatten)]
            a: ServeArgs,
        }
        Only::parse_from(["smartdns-panel"]).a
    }
}

async fn connect(url: &str) -> anyhow::Result<PgPool> {
    for attempt in 1..=30 {
        match PgPoolOptions::new().max_connections(20).connect(url).await {
            Ok(p) => return Ok(p),
            Err(e) if attempt < 30 => {
                tracing::warn!("database not ready ({e}), retrying");
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
            Err(e) => return Err(e.into()),
        }
    }
    unreachable!()
}

async fn create_admin(
    db: &PgPool,
    username: &str,
    password: &str,
    sudo: bool,
) -> anyhow::Result<()> {
    anyhow::ensure!(
        password.len() >= 8,
        "password must be at least 8 characters"
    );
    sqlx::query("INSERT INTO admins (username, password_hash, is_sudo) VALUES ($1, $2, $3)")
        .bind(username)
        .bind(auth::hash_password(password)?)
        .bind(sudo)
        .execute(db)
        .await?;
    Ok(())
}

async fn serve(db: PgPool, a: ServeArgs) -> anyhow::Result<()> {
    db::seed(&db).await?;
    let (admins,): (i64,) = sqlx::query_as("SELECT count(*) FROM admins")
        .fetch_one(&db)
        .await?;
    if admins == 0 {
        match (&a.sudo_username, &a.sudo_password) {
            (Some(u), Some(p)) => {
                create_admin(&db, u, p, true).await?;
                tracing::info!("created sudo admin {u}");
            }
            _ => tracing::warn!(
                "no admin exists: set SUDO_USERNAME and SUDO_PASSWORD, or run `smartdns-panel create-admin --sudo`"
            ),
        }
    }

    let state = AppState {
        jwt: Arc::new(auth::JwtKeys::new(&db::jwt_secret(&db).await?)),
        db: db.clone(),
        public_url: a.public_url.trim_end_matches('/').to_string(),
        trust_proxy: a.trust_proxy,
        control: sync::Control::default(),
        started: std::time::Instant::now(),
        sync_now: Arc::new(Notify::new()),
    };
    tokio::spawn(sync::run(
        db,
        state.sync_now.clone(),
        Duration::from_secs(a.sync_interval_secs.max(2)),
        state.control.clone(),
    ));

    let index = a.web_dir.join("index.html");
    if !index.exists() {
        tracing::warn!(
            "no web UI at {} (set PANEL_WEB_DIR); serving the API only",
            a.web_dir.display()
        );
    }
    // Unknown /api paths answer JSON 404; every other path is the single-page app.
    let spa = tower_http::services::ServeDir::new(&a.web_dir)
        .fallback(tower_http::services::ServeFile::new(index));
    // A subscription link opens the portal in a browser and returns the
    // app subscription to apps (Accept: application/json or ?format=json).
    let sub_page = spa.clone();
    let sub_link = move |State(st): State<AppState>,
                         Path(token): Path<String>,
                         req: axum::extract::Request| {
        let page = sub_page.clone();
        async move {
            use axum::response::IntoResponse;
            use tower::ServiceExt;
            if routes::sub::wants_json(req.headers(), req.uri().query()) {
                let q = req
                    .uri()
                    .query()
                    .and_then(serde_urlencoded_device)
                    .unwrap_or_default();
                routes::sub::client_response(&st, &token, &q).await
            } else {
                match page.oneshot(req).await {
                    Ok(r) => r.into_response(),
                    Err(e) => match e {},
                }
            }
        }
    };
    let app = routes::router()
        .route("/sub/{token}", axum::routing::get(sub_link))
        .route(
            "/api/{*rest}",
            axum::routing::any(|| async { error::ApiError::NotFound }),
        )
        .fallback_service(spa)
        .layer(CorsLayer::permissive())
        .layer(TraceLayer::new_for_http())
        .with_state(state);
    let ln = tokio::net::TcpListener::bind(a.listen).await?;
    tracing::info!("panel listening on http://{}", a.listen);
    axum::serve(ln, app.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}
