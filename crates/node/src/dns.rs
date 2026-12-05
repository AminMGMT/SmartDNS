//! The DNS listener (UDP and TCP) and the query pipeline:
//! identify client → match profile rules → proxy / block / rewrite / resolve.

use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use hickory_proto::op::{Edns, Message, MessageType, OpCode, Query, ResponseCode};
use hickory_proto::rr::rdata::{A, AAAA};
use hickory_proto::rr::{RData, Record, RecordType};
use smartdns_shared::{BlockMode, RuleAction, normalize_domain};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UdpSocket};
use tokio::sync::Semaphore;
use tokio::time::timeout;
use tracing::{debug, warn};

use crate::Ctx;
use crate::cache::Key;
use crate::stats::Stats;
use crate::upstream;

const PROXY_TTL: u32 = 60;
const SYNTH_TTL: u32 = 300;
const OUR_EDNS_PAYLOAD: u16 = 1232;
const MAX_INFLIGHT_UDP: usize = 8192;
const TCP_IDLE: Duration = Duration::from_secs(10);

pub async fn serve_udp(ctx: Arc<Ctx>, addr: SocketAddr) -> anyhow::Result<()> {
    let sock = Arc::new(UdpSocket::bind(addr).await?);
    tracing::info!("dns udp listening on {addr}");
    let slots = Arc::new(Semaphore::new(MAX_INFLIGHT_UDP));
    let mut buf = vec![0u8; 4096];
    loop {
        let (n, src) = match sock.recv_from(&mut buf).await {
            Ok(v) => v,
            Err(e) => {
                debug!("udp recv: {e}");
                continue;
            }
        };
        let Ok(permit) = slots.clone().try_acquire_owned() else {
            continue;
        };
        let data = buf[..n].to_vec();
        let (ctx, sock) = (ctx.clone(), sock.clone());
        tokio::spawn(async move {
            if let Some(resp) = handle(&ctx, src.ip(), &data, true).await {
                let _ = sock.send_to(&resp, src).await;
            }
            drop(permit);
        });
    }
}

pub async fn serve_tcp(ctx: Arc<Ctx>, addr: SocketAddr) -> anyhow::Result<()> {
    let ln = TcpListener::bind(addr).await?;
    tracing::info!("dns tcp listening on {addr}");
    loop {
        let (stream, src) = match ln.accept().await {
            Ok(v) => v,
            Err(e) => {
                warn!("tcp accept: {e}");
                continue;
            }
        };
        let ctx = ctx.clone();
        tokio::spawn(async move {
            let _ = tcp_conn(&ctx, stream, src.ip()).await;
        });
    }
}

async fn tcp_conn(ctx: &Ctx, mut s: TcpStream, src: IpAddr) -> anyhow::Result<()> {
    loop {
        let len = timeout(TCP_IDLE, s.read_u16()).await?? as usize;
        let mut buf = vec![0u8; len];
        timeout(TCP_IDLE, s.read_exact(&mut buf)).await??;
        if let Some(resp) = handle(ctx, src, &buf, false).await {
            let mut out = Vec::with_capacity(resp.len() + 2);
            out.extend_from_slice(&(resp.len() as u16).to_be_bytes());
            out.extend_from_slice(&resp);
            s.write_all(&out).await?;
        }
    }
}

/// How a client is recognised: by its address (plain DNS), or by a device
/// token (DNS over HTTPS / TLS).
#[derive(Clone, Copy)]
pub enum Who<'a> {
    Ip(IpAddr),
    Token(&'a str),
}

/// Handles one query in wire format. `None` means drop it silently.
pub async fn handle(ctx: &Ctx, src: IpAddr, wire: &[u8], udp: bool) -> Option<Vec<u8>> {
    handle_as(ctx, Who::Ip(src), wire, udp).await
}

pub async fn handle_as(ctx: &Ctx, who: Who<'_>, wire: &[u8], udp: bool) -> Option<Vec<u8>> {
    let req = Message::from_vec(wire).ok()?;
    if req.message_type() != MessageType::Query {
        return None;
    }
    Stats::inc(&ctx.stats.dns_queries);
    let resp = answer(ctx, who, &req).await;
    finish(&req, resp, udp)
}

async fn answer(ctx: &Ctx, who: Who<'_>, req: &Message) -> Message {
    if req.op_code() != OpCode::Query {
        return reply(req, ResponseCode::NotImp);
    }
    let [q] = req.queries() else {
        return reply(req, ResponseCode::FormErr);
    };

    let state = ctx.state.get();
    let client = match who {
        Who::Ip(ip) => state.client_by_ip(ip),
        Who::Token(t) => state.client_by_token(t),
    };
    let Some(client) = client else {
        Stats::inc(&ctx.stats.dns_refused);
        return reply(req, ResponseCode::Refused);
    };
    let name = normalize_domain(&q.name().to_ascii());

    match client.matcher.lookup(&name) {
        Some(RuleAction::Proxy) => match q.query_type() {
            RecordType::A => match state.public_ipv4 {
                Some(ip) => with_answer(req, q, RData::A(A(ip)), PROXY_TTL),
                None => reply(req, ResponseCode::ServFail),
            },
            RecordType::AAAA => match state.public_ipv6 {
                Some(ip) => with_answer(req, q, RData::AAAA(AAAA(ip)), PROXY_TTL),
                // No IPv6 relay: withhold AAAA so clients cannot route around it.
                None => reply(req, ResponseCode::NoError),
            },
            // No HTTPS/SVCB hints (QUIC, ECH, address hints) for relayed names.
            RecordType::HTTPS | RecordType::SVCB => reply(req, ResponseCode::NoError),
            _ => resolve(ctx, req, q, &state.config.upstreams).await,
        },
        Some(RuleAction::Block) => match (state.block_mode(), q.query_type()) {
            (BlockMode::Nxdomain, _) => reply(req, ResponseCode::NXDomain),
            (BlockMode::ZeroIp, RecordType::A) => with_answer(
                req,
                q,
                RData::A(A(std::net::Ipv4Addr::UNSPECIFIED)),
                SYNTH_TTL,
            ),
            (BlockMode::ZeroIp, RecordType::AAAA) => with_answer(
                req,
                q,
                RData::AAAA(AAAA(std::net::Ipv6Addr::UNSPECIFIED)),
                SYNTH_TTL,
            ),
            (BlockMode::ZeroIp, _) => reply(req, ResponseCode::NoError),
        },
        Some(RuleAction::Rewrite(ip)) => match (q.query_type(), ip) {
            (RecordType::A, IpAddr::V4(v4)) => with_answer(req, q, RData::A(A(*v4)), SYNTH_TTL),
            (RecordType::AAAA, IpAddr::V6(v6)) => {
                with_answer(req, q, RData::AAAA(AAAA(*v6)), SYNTH_TTL)
            }
            _ => reply(req, ResponseCode::NoError),
        },
        Some(RuleAction::Direct) | None => resolve(ctx, req, q, &state.config.upstreams).await,
    }
}

async fn resolve(ctx: &Ctx, req: &Message, q: &Query, upstreams: &[String]) -> Message {
    let key = Key {
        name: normalize_domain(&q.name().to_ascii()),
        qtype: u16::from(q.query_type()),
        qclass: u16::from(q.query_class()),
    };
    if let Some(mut m) = ctx.cache.get(&key, req.id()) {
        Stats::inc(&ctx.stats.cache_hits);
        m.set_recursion_desired(req.recursion_desired());
        return m;
    }
    // A fresh query: only the question and our own EDNS. The client's ECS and DO
    // bits are not forwarded, so every cached answer is the same for every client.
    let mut up = Message::new();
    up.set_message_type(MessageType::Query);
    up.set_op_code(OpCode::Query);
    up.set_recursion_desired(true);
    up.add_query(q.clone());
    let mut edns = Edns::new();
    edns.set_max_payload(OUR_EDNS_PAYLOAD);
    up.set_edns(edns);

    match upstream::exchange(upstreams, &up).await {
        Ok(mut m) => {
            ctx.cache.put(key, &m);
            m.set_id(req.id());
            m.set_recursion_desired(req.recursion_desired());
            m
        }
        Err(e) => {
            debug!("upstream failed for {}: {e}", q.name());
            reply(req, ResponseCode::ServFail)
        }
    }
}

fn reply(req: &Message, rcode: ResponseCode) -> Message {
    let mut m = Message::new();
    m.set_id(req.id());
    m.set_message_type(MessageType::Response);
    m.set_op_code(req.op_code());
    m.set_recursion_desired(req.recursion_desired());
    m.set_recursion_available(true);
    m.set_response_code(rcode);
    m.add_queries(req.queries().to_vec());
    m
}

fn with_answer(req: &Message, q: &Query, data: RData, ttl: u32) -> Message {
    let mut m = reply(req, ResponseCode::NoError);
    m.add_answer(Record::from_rdata(q.name().clone(), ttl, data));
    m
}

/// Sets EDNS to match the request and enforces the UDP size limit.
fn finish(req: &Message, mut resp: Message, udp: bool) -> Option<Vec<u8>> {
    let client_payload = req.extensions().as_ref().map(|e| e.max_payload());
    match client_payload {
        Some(_) => {
            let mut e = Edns::new();
            e.set_max_payload(OUR_EDNS_PAYLOAD);
            resp.set_edns(e);
        }
        None => {
            resp.extensions_mut().take();
        }
    }
    let wire = resp.to_vec().ok()?;
    let limit = if udp {
        client_payload.map(|p| p.clamp(512, 4096)).unwrap_or(512) as usize
    } else {
        65535
    };
    if wire.len() <= limit {
        return Some(wire);
    }
    // Too big: header + question with TC set, so the client retries over TCP.
    let mut t = reply(req, resp.response_code());
    t.set_truncated(true);
    if client_payload.is_some() {
        let mut e = Edns::new();
        e.set_max_payload(OUR_EDNS_PAYLOAD);
        t.set_edns(e);
    }
    t.to_vec().ok()
}
