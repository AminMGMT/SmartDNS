//! DNS over TLS (port 853) and DNS over HTTPS (on the relay's port 443).
//!
//! Both use the operator's certificate for the node's DNS hostname (set per
//! node in the panel). A device is recognised by its token: the first label of
//! the TLS server name (`<token>.dns.example.com`) or, for HTTPS, the path
//! (`/dns-query/<token>`). Without a token the client's address is used.

use std::convert::Infallible;
use std::net::{IpAddr, SocketAddr};
use std::path::Path;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use anyhow::Context as _;
use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Incoming;
use hyper::{Method, Request, Response, StatusCode};
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::timeout;
use tokio_rustls::TlsAcceptor;
use tracing::{debug, info, warn};

use crate::Ctx;
use crate::dns::{Who, handle_as};

const IDLE: Duration = Duration::from_secs(30);
const MAX_QUERY: usize = 4096;

/// Loads `dns.crt` / `dns.key` from the data dir. Missing files turn the
/// feature off; broken files are an error.
pub fn load_tls(dir: &Path) -> anyhow::Result<Option<Arc<rustls::ServerConfig>>> {
    let (crt, key) = (dir.join("dns.crt"), dir.join("dns.key"));
    if !crt.exists() || !key.exists() {
        info!(
            "no {} / {}: DNS over HTTPS and TLS are off",
            crt.display(),
            key.display()
        );
        return Ok(None);
    }
    let certs: Vec<CertificateDer<'static>> = pem_blocks(&std::fs::read_to_string(&crt)?)
        .into_iter()
        .filter(|(label, _)| label == "CERTIFICATE")
        .map(|(_, der)| CertificateDer::from(der))
        .collect();
    anyhow::ensure!(!certs.is_empty(), "{} has no certificate", crt.display());
    let key = pem_blocks(&std::fs::read_to_string(&key)?)
        .into_iter()
        .find_map(|(label, der)| match label.as_str() {
            "PRIVATE KEY" => Some(PrivateKeyDer::Pkcs8(der.into())),
            "RSA PRIVATE KEY" => Some(PrivateKeyDer::Pkcs1(der.into())),
            "EC PRIVATE KEY" => Some(PrivateKeyDer::Sec1(der.into())),
            _ => None,
        })
        .with_context(|| format!("{} has no private key", key.display()))?;
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut cfg = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()?
        .with_no_client_auth()
        .with_single_cert(certs, key)
        .context("loading the DNS certificate")?;
    cfg.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec(), b"dot".to_vec()];
    info!("DNS over HTTPS and TLS are on");
    Ok(Some(Arc::new(cfg)))
}

fn pem_blocks(text: &str) -> Vec<(String, Vec<u8>)> {
    let mut out = Vec::new();
    let mut cur: Option<(String, String)> = None;
    for line in text.lines().map(str::trim) {
        if let Some(l) = line
            .strip_prefix("-----BEGIN ")
            .and_then(|l| l.strip_suffix("-----"))
        {
            cur = Some((l.to_string(), String::new()));
        } else if line.starts_with("-----END ") {
            if let Some((label, b64)) = cur.take()
                && let Ok(der) = data_encoding::BASE64.decode(b64.as_bytes())
            {
                out.push((label, der));
            }
        } else if let Some((_, b64)) = cur.as_mut() {
            b64.push_str(line);
        }
    }
    out
}

/// The device token in a server name under `domain`; `Some(None)` for the bare
/// domain, `None` when the name is not ours at all.
pub fn token_from_sni(sni: &str, domain: &str) -> Option<Option<String>> {
    let sni = sni.trim_end_matches('.').to_ascii_lowercase();
    if sni == domain {
        return Some(None);
    }
    let label = sni.strip_suffix(domain)?.strip_suffix('.')?;
    (!label.is_empty() && !label.contains('.')).then(|| Some(label.to_string()))
}

fn dns_domain(ctx: &Ctx) -> Option<String> {
    ctx.state.get().config.dns_domain.clone()
}

// ------------------------------------------------------------------ DoT

pub async fn serve_dot(ctx: Arc<Ctx>, addr: SocketAddr) -> anyhow::Result<()> {
    let Some(tls) = ctx.dns_tls.clone() else {
        return Ok(());
    };
    let acceptor = TlsAcceptor::from(tls);
    let ln = TcpListener::bind(addr).await?;
    info!("dns over tls listening on {addr}");
    loop {
        let (stream, src) = match ln.accept().await {
            Ok(v) => v,
            Err(e) => {
                warn!("dot accept: {e}");
                continue;
            }
        };
        let (ctx, acceptor) = (ctx.clone(), acceptor.clone());
        tokio::spawn(async move {
            if let Err(e) = dot_conn(&ctx, acceptor, stream, src.ip()).await {
                debug!("dot {src}: {e}");
            }
        });
    }
}

async fn dot_conn(
    ctx: &Ctx,
    acceptor: TlsAcceptor,
    stream: TcpStream,
    src: IpAddr,
) -> anyhow::Result<()> {
    let mut s = timeout(IDLE, acceptor.accept(stream)).await??;
    let sni = s.get_ref().1.server_name().map(str::to_string);
    let token = match (sni, dns_domain(ctx)) {
        (Some(sni), Some(d)) => token_from_sni(&sni, &d).flatten(),
        _ => None,
    };
    loop {
        let len = timeout(IDLE, s.read_u16()).await?? as usize;
        let mut buf = vec![0u8; len];
        timeout(IDLE, s.read_exact(&mut buf)).await??;
        let who = match &token {
            Some(t) => Who::Token(t),
            None => Who::Ip(src),
        };
        if let Some(resp) = handle_as(ctx, who, &buf, false).await {
            let mut out = Vec::with_capacity(resp.len() + 2);
            out.extend_from_slice(&(resp.len() as u16).to_be_bytes());
            out.extend_from_slice(&resp);
            s.write_all(&out).await?;
        }
    }
}

// ------------------------------------------------------------------ DoH

/// True when the relay should hand a TLS connection for `sni` to DoH.
pub fn is_doh_name(ctx: &Ctx, sni: &str) -> bool {
    ctx.dns_tls.is_some() && dns_domain(ctx).is_some_and(|d| token_from_sni(sni, &d).is_some())
}

/// Serves DNS over HTTPS on a connection whose first bytes (`head`, the
/// ClientHello) the relay already read.
pub async fn serve_https(
    ctx: Arc<Ctx>,
    stream: TcpStream,
    head: Vec<u8>,
    src: IpAddr,
    sni: String,
) -> anyhow::Result<()> {
    let tls = ctx.dns_tls.clone().context("no DNS certificate")?;
    let s = timeout(
        IDLE,
        TlsAcceptor::from(tls).accept(Prefixed {
            head,
            pos: 0,
            inner: stream,
        }),
    )
    .await??;
    let sni_token = dns_domain(&ctx)
        .and_then(|d| token_from_sni(&sni, &d))
        .flatten();
    let svc = hyper::service::service_fn(move |req| {
        let (ctx, sni_token) = (ctx.clone(), sni_token.clone());
        async move { Ok::<_, Infallible>(doh_request(&ctx, req, src, sni_token).await) }
    });
    hyper_util::server::conn::auto::Builder::new(hyper_util::rt::TokioExecutor::new())
        .serve_connection(hyper_util::rt::TokioIo::new(s), svc)
        .await
        .map_err(|e| anyhow::anyhow!("doh: {e}"))?;
    Ok(())
}

fn plain(code: StatusCode, msg: &'static str) -> Response<Full<Bytes>> {
    Response::builder()
        .status(code)
        .header("content-type", "text/plain")
        .body(Full::new(Bytes::from_static(msg.as_bytes())))
        .unwrap()
}

async fn doh_request(
    ctx: &Ctx,
    req: Request<Incoming>,
    src: IpAddr,
    sni_token: Option<String>,
) -> Response<Full<Bytes>> {
    let path = req.uri().path().trim_end_matches('/').to_string();
    let path_token = match path.strip_prefix("/dns-query") {
        Some("") => None,
        Some(rest) => match rest.strip_prefix('/') {
            Some(t) if !t.is_empty() && !t.contains('/') => Some(t.to_ascii_lowercase()),
            _ => return plain(StatusCode::NOT_FOUND, "not found"),
        },
        None => return plain(StatusCode::NOT_FOUND, "not found"),
    };
    let wire = match *req.method() {
        Method::GET => {
            let q = req.uri().query().unwrap_or("");
            let Some(v) = q.split('&').find_map(|kv| kv.strip_prefix("dns=")) else {
                return plain(StatusCode::BAD_REQUEST, "missing dns parameter");
            };
            match data_encoding::BASE64URL_NOPAD.decode(v.trim_end_matches('=').as_bytes()) {
                Ok(b) if b.len() <= MAX_QUERY => b,
                _ => return plain(StatusCode::BAD_REQUEST, "bad dns parameter"),
            }
        }
        Method::POST => {
            let ok_type = req
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .is_some_and(|v| v.starts_with("application/dns-message"));
            if !ok_type {
                return plain(StatusCode::UNSUPPORTED_MEDIA_TYPE, "use application/dns-message");
            }
            match Limited::new(req.into_body(), MAX_QUERY).collect().await {
                Ok(b) => b.to_bytes().to_vec(),
                Err(_) => return plain(StatusCode::PAYLOAD_TOO_LARGE, "query too large"),
            }
        }
        _ => return plain(StatusCode::METHOD_NOT_ALLOWED, "use GET or POST"),
    };
    let token = path_token.or(sni_token);
    let who = match &token {
        Some(t) => Who::Token(t),
        None => Who::Ip(src),
    };
    match handle_as(ctx, who, &wire, false).await {
        Some(resp) => Response::builder()
            .header("content-type", "application/dns-message")
            .header("cache-control", "max-age=0")
            .body(Full::new(Bytes::from(resp)))
            .unwrap(),
        None => plain(StatusCode::BAD_REQUEST, "not a DNS query"),
    }
}

/// A stream that first replays bytes already read from it.
struct Prefixed {
    head: Vec<u8>,
    pos: usize,
    inner: TcpStream,
}

impl AsyncRead for Prefixed {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        if self.pos < self.head.len() {
            let n = (self.head.len() - self.pos).min(buf.remaining());
            let start = self.pos;
            buf.put_slice(&self.head[start..start + n]);
            self.pos += n;
            return Poll::Ready(Ok(()));
        }
        Pin::new(&mut self.inner).poll_read(cx, buf)
    }
}

impl AsyncWrite for Prefixed {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        data: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.inner).poll_write(cx, data)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }
    fn poll_shutdown(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

#[cfg(test)]
mod tests {
    use super::token_from_sni;

    #[test]
    fn sni_tokens() {
        let d = "dns.example.com";
        assert_eq!(token_from_sni("dns.example.com", d), Some(None));
        assert_eq!(
            token_from_sni("ab12cd.dns.example.com", d),
            Some(Some("ab12cd".into()))
        );
        assert_eq!(token_from_sni("a.b.dns.example.com", d), None);
        assert_eq!(token_from_sni("xdns.example.com", d), None);
        assert_eq!(token_from_sni("store.playstation.com", d), None);
    }
}
