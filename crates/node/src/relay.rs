//! Transparent relay: reads the TLS SNI (port 443) or HTTP Host (port 80),
//! checks the client and the name, and copies bytes to the real host.
//! TLS is never terminated.

use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use smartdns_shared::{RuleAction, normalize_domain};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::timeout;
use tracing::{debug, info, warn};

use crate::Ctx;
use crate::stats::Stats;
use crate::upstream;

const HELLO_TIMEOUT: Duration = Duration::from_secs(10);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
const IDLE_TIMEOUT: Duration = Duration::from_secs(300);
const MAX_HEAD: usize = 16 * 1024 + 5;

#[derive(Clone, Copy, Debug)]
pub enum Kind {
    Tls,
    Http,
}

impl Kind {
    /// The port the relay dials on the real host, whatever port it listens on.
    fn target_port(self) -> u16 {
        match self {
            Kind::Tls => 443,
            Kind::Http => 80,
        }
    }
}

pub async fn serve(ctx: Arc<Ctx>, addr: SocketAddr, kind: Kind) -> anyhow::Result<()> {
    let ln = TcpListener::bind(addr).await?;
    info!("relay {kind:?} listening on {addr}");
    loop {
        let (stream, src) = match ln.accept().await {
            Ok(v) => v,
            Err(e) => {
                warn!("relay accept: {e}");
                continue;
            }
        };
        let Ok(permit) = ctx.relay_slots.clone().try_acquire_owned() else {
            Stats::inc(&ctx.stats.relay_refused);
            continue;
        };
        let ctx = ctx.clone();
        tokio::spawn(async move {
            Stats::inc(&ctx.stats.relay_active);
            Stats::inc(&ctx.stats.relay_total);
            if let Err(e) = handle(&ctx, stream, src.ip(), kind.target_port(), kind).await {
                debug!("relay {src}: {e}");
            }
            ctx.stats.relay_active.fetch_sub(1, Ordering::Relaxed);
            drop(permit);
        });
    }
}

async fn handle(
    ctx: &Arc<Ctx>,
    mut client: TcpStream,
    src: IpAddr,
    port: u16,
    kind: Kind,
) -> anyhow::Result<()> {
    let _ = client.set_nodelay(true);
    // With DNS over HTTPS on, the server name decides first: our own DNS
    // hostname is served here, whoever asks (devices prove who they are with
    // their token).
    let mut head = Vec::with_capacity(2048);
    let mut early_host = None;
    if matches!(kind, Kind::Tls) && ctx.dns_tls.is_some() && ctx.state.get().config.dns_domain.is_some() {
        let host = timeout(HELLO_TIMEOUT, read_host(&mut client, &mut head, kind)).await??;
        if crate::doh::is_doh_name(ctx, &host) {
            Stats::inc(&ctx.stats.relay_total);
            return crate::doh::serve_https(ctx.clone(), client, head, src, host).await;
        }
        early_host = Some(host);
    }
    // Who is it? Refuse before reading anything from strangers.
    let (user, upstreams, public_ips) = {
        let state = ctx.state.get();
        let Some(c) = state.client_by_ip(src) else {
            Stats::inc(&ctx.stats.relay_refused);
            anyhow::bail!("unknown client");
        };
        let publics: Vec<IpAddr> = state
            .public_ipv4
            .map(IpAddr::V4)
            .into_iter()
            .chain(state.public_ipv6.map(IpAddr::V6))
            .collect();
        (c.user, state.config.upstreams.clone(), publics)
    };

    let host = match early_host {
        Some(h) => h,
        None => timeout(HELLO_TIMEOUT, read_host(&mut client, &mut head, kind)).await??,
    };
    let host = normalize_domain(&host);

    // Only names this client's profile actually routes through the relay.
    {
        let state = ctx.state.get();
        let allowed = state
            .client_by_ip(src)
            .is_some_and(|c| matches!(c.matcher.lookup(&host), Some(RuleAction::Proxy)));
        if !allowed {
            Stats::inc(&ctx.stats.relay_refused);
            anyhow::bail!("{host} is not a proxied name for this client");
        }
    }

    let want_v6 = public_ips.iter().any(IpAddr::is_ipv6);
    let addrs: Vec<IpAddr> = upstream::resolve(&upstreams, &host, want_v6)
        .await?
        .into_iter()
        .filter(|ip| is_public(ip) && !public_ips.contains(ip))
        .collect();
    if addrs.is_empty() {
        anyhow::bail!("{host} has no public address");
    }
    let mut target = None;
    for ip in &addrs {
        if let Ok(Ok(s)) = timeout(CONNECT_TIMEOUT, TcpStream::connect((*ip, port))).await {
            target = Some(s);
            break;
        }
    }
    let mut target = target.ok_or_else(|| anyhow::anyhow!("cannot connect to {host}:{port}"))?;
    let _ = target.set_nodelay(true);
    target.write_all(&head).await?;

    let counters = user.map(|u| ctx.usage.counters(u));
    if let Some(c) = &counters {
        c.up.fetch_add(head.len() as u64, Ordering::Relaxed);
    }

    let (mut cr, mut cw) = client.into_split();
    let (mut tr, mut tw) = target.into_split();
    let up = counters.as_ref().map(|c| &c.up);
    let down = counters.as_ref().map(|c| &c.down);
    tokio::join!(pipe(&mut cr, &mut tw, up), pipe(&mut tr, &mut cw, down));
    Ok(())
}

/// Copies until EOF, error or idle timeout, adding to `counter` as it goes.
async fn pipe<R, W>(r: &mut R, w: &mut W, counter: Option<&AtomicU64>)
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let mut buf = vec![0u8; 32 * 1024];
    loop {
        let n = match timeout(IDLE_TIMEOUT, r.read(&mut buf)).await {
            Ok(Ok(0)) | Ok(Err(_)) | Err(_) => break,
            Ok(Ok(n)) => n,
        };
        if w.write_all(&buf[..n]).await.is_err() {
            break;
        }
        if let Some(c) = counter {
            c.fetch_add(n as u64, Ordering::Relaxed);
        }
    }
    let _ = w.shutdown().await;
}

async fn read_host(s: &mut TcpStream, head: &mut Vec<u8>, kind: Kind) -> anyhow::Result<String> {
    let mut buf = [0u8; 4096];
    loop {
        match kind {
            Kind::Tls => match parse_sni(head) {
                Parse::Done(h) => return Ok(h),
                Parse::Invalid => anyhow::bail!("not a TLS ClientHello with SNI"),
                Parse::NeedMore => {}
            },
            Kind::Http => match parse_http_host(head) {
                Parse::Done(h) => return Ok(h),
                Parse::Invalid => anyhow::bail!("no Host header"),
                Parse::NeedMore => {}
            },
        }
        if head.len() >= MAX_HEAD {
            anyhow::bail!("handshake too large");
        }
        let n = s.read(&mut buf).await?;
        if n == 0 {
            anyhow::bail!("closed before handshake");
        }
        head.extend_from_slice(&buf[..n]);
    }
}

#[derive(Debug, PartialEq)]
pub enum Parse {
    Done(String),
    NeedMore,
    Invalid,
}

/// Extracts the server_name from a TLS ClientHello held in `b`.
pub fn parse_sni(b: &[u8]) -> Parse {
    if b.len() < 5 {
        return Parse::NeedMore;
    }
    if b[0] != 0x16 || b[1] != 0x03 {
        return Parse::Invalid;
    }
    let rec_len = u16::from_be_bytes([b[3], b[4]]) as usize;
    if b.len() < 5 + rec_len {
        return Parse::NeedMore;
    }
    match sni_from_handshake(&b[5..5 + rec_len]) {
        Some(h) => Parse::Done(h),
        None => Parse::Invalid,
    }
}

fn sni_from_handshake(h: &[u8]) -> Option<String> {
    let mut r = Reader(h);
    if r.u8()? != 0x01 {
        return None; // not ClientHello
    }
    let len = r.u24()? as usize;
    let mut r = Reader(r.take(len)?);
    r.take(2 + 32)?; // version + random
    let sid = r.u8()? as usize;
    r.take(sid)?;
    let cs = r.u16()? as usize;
    r.take(cs)?;
    let comp = r.u8()? as usize;
    r.take(comp)?;
    let ext_len = r.u16()? as usize;
    let mut exts = Reader(r.take(ext_len)?);
    while !exts.0.is_empty() {
        let typ = exts.u16()?;
        let len = exts.u16()? as usize;
        let data = exts.take(len)?;
        if typ == 0x0000 {
            let mut sn = Reader(data);
            let list_len = sn.u16()? as usize;
            let mut list = Reader(sn.take(list_len)?);
            while !list.0.is_empty() {
                let kind = list.u8()?;
                let n = list.u16()? as usize;
                let name = list.take(n)?;
                if kind == 0 {
                    let s = std::str::from_utf8(name).ok()?;
                    if valid_hostname(s) {
                        return Some(s.to_string());
                    }
                    return None;
                }
            }
        }
    }
    None
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        if self.0.len() < n {
            return None;
        }
        let (a, b) = self.0.split_at(n);
        self.0 = b;
        Some(a)
    }
    fn u8(&mut self) -> Option<u8> {
        self.take(1).map(|b| b[0])
    }
    fn u16(&mut self) -> Option<u16> {
        self.take(2).map(|b| u16::from_be_bytes([b[0], b[1]]))
    }
    fn u24(&mut self) -> Option<u32> {
        self.take(3)
            .map(|b| u32::from_be_bytes([0, b[0], b[1], b[2]]))
    }
}

/// Extracts the Host header (without port) from an HTTP/1.x request head.
pub fn parse_http_host(b: &[u8]) -> Parse {
    let Some(end) = b.windows(4).position(|w| w == b"\r\n\r\n") else {
        return if b.len() > 8192 {
            Parse::Invalid
        } else {
            Parse::NeedMore
        };
    };
    let Ok(text) = std::str::from_utf8(&b[..end]) else {
        return Parse::Invalid;
    };
    for line in text.split("\r\n").skip(1) {
        if let Some((k, v)) = line.split_once(':')
            && k.trim().eq_ignore_ascii_case("host")
        {
            let v = v.trim();
            let host = if v.starts_with('[') {
                v
            } else {
                v.rsplit_once(':').map(|(h, _)| h).unwrap_or(v)
            };
            return if valid_hostname(host) {
                Parse::Done(host.to_string())
            } else {
                Parse::Invalid
            };
        }
    }
    Parse::Invalid
}

fn valid_hostname(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 253
        && s.contains('.')
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'.' || c == b'_')
}

/// True for globally routable addresses only (no loopback, private, link-local,
/// CGNAT, multicast, documentation …), so the relay cannot reach internal hosts.
pub fn is_public(ip: &IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(v) => {
            let o = v.octets();
            !(v.is_private()
                || v.is_loopback()
                || v.is_link_local()
                || v.is_broadcast()
                || v.is_documentation()
                || v.is_unspecified()
                || v.is_multicast()
                || o[0] == 0
                || (o[0] == 100 && (o[1] & 0xc0) == 64)
                || (o[0] == 198 && (o[1] & 0xfe) == 18)
                || o[0] >= 240)
        }
        IpAddr::V6(v) => {
            let s = v.segments();
            !(v.is_loopback()
                || v.is_unspecified()
                || v.is_multicast()
                || (s[0] & 0xfe00) == 0xfc00
                || (s[0] & 0xffc0) == 0xfe80
                || (s[0] == 0x2001 && s[1] == 0x0db8))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn client_hello(host: &str) -> Vec<u8> {
        let name = host.as_bytes();
        let mut sni = Vec::new();
        sni.extend_from_slice(&((name.len() + 3) as u16).to_be_bytes());
        sni.push(0);
        sni.extend_from_slice(&(name.len() as u16).to_be_bytes());
        sni.extend_from_slice(name);
        let mut exts = Vec::new();
        exts.extend_from_slice(&[0x00, 0x00]);
        exts.extend_from_slice(&(sni.len() as u16).to_be_bytes());
        exts.extend_from_slice(&sni);
        let mut body = vec![0x03, 0x03];
        body.extend_from_slice(&[7u8; 32]);
        body.push(0); // session id
        body.extend_from_slice(&[0x00, 0x02, 0x13, 0x01]); // one cipher suite
        body.extend_from_slice(&[0x01, 0x00]); // null compression
        body.extend_from_slice(&(exts.len() as u16).to_be_bytes());
        body.extend_from_slice(&exts);
        let mut hs = vec![0x01];
        hs.extend_from_slice(&(body.len() as u32).to_be_bytes()[1..]);
        hs.extend_from_slice(&body);
        let mut rec = vec![0x16, 0x03, 0x01];
        rec.extend_from_slice(&(hs.len() as u16).to_be_bytes());
        rec.extend_from_slice(&hs);
        rec
    }

    #[test]
    fn sni_parsing() {
        let ch = client_hello("store.playstation.com");
        assert_eq!(parse_sni(&ch), Parse::Done("store.playstation.com".into()));
        assert_eq!(parse_sni(&ch[..20]), Parse::NeedMore);
        assert_eq!(parse_sni(b"GET / HTTP/1.1\r\n"), Parse::Invalid);
    }

    #[test]
    fn http_host_parsing() {
        let req =
            b"GET /x HTTP/1.1\r\nUser-Agent: a\r\nHost: gs2.ww.prod.dl.playstation.net:80\r\n\r\n";
        assert_eq!(
            parse_http_host(req),
            Parse::Done("gs2.ww.prod.dl.playstation.net".into())
        );
        assert_eq!(
            parse_http_host(b"GET / HTTP/1.1\r\nHost: a.com"),
            Parse::NeedMore
        );
    }

    #[test]
    fn public_addresses() {
        for bad in [
            "10.1.2.3",
            "127.0.0.1",
            "192.168.1.1",
            "100.64.0.1",
            "169.254.1.1",
            "::1",
            "fd00::1",
            "::ffff:10.0.0.1",
        ] {
            assert!(!is_public(&bad.parse().unwrap()), "{bad}");
        }
        for good in ["1.1.1.1", "8.8.8.8", "2606:4700::1111"] {
            assert!(is_public(&good.parse().unwrap()), "{good}");
        }
    }
}
