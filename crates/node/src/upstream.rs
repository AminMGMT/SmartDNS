//! Plain DNS upstreams over UDP (TCP on truncation), hedged: the first resolver
//! is asked at once, each next one after a short delay, first usable answer wins.

use std::net::{IpAddr, SocketAddr};
use std::time::Duration;

use anyhow::{Context, anyhow, bail};
use hickory_proto::op::{Message, MessageType, OpCode, Query, ResponseCode};
use hickory_proto::rr::{Name, RData, RecordType};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpStream, UdpSocket};
use tokio::task::JoinSet;
use tokio::time::timeout;

const HEDGE_DELAY: Duration = Duration::from_millis(150);
const QUERY_TIMEOUT: Duration = Duration::from_secs(3);

/// Parses `host:port` or a bare IP (port 53).
pub fn parse_upstream(s: &str) -> Option<SocketAddr> {
    s.parse::<SocketAddr>()
        .ok()
        .or_else(|| s.parse::<IpAddr>().ok().map(|ip| SocketAddr::new(ip, 53)))
}

/// Sends `query` (wire format, any ID) and returns the first usable response.
pub async fn exchange(upstreams: &[String], query: &Message) -> anyhow::Result<Message> {
    let addrs: Vec<SocketAddr> = upstreams.iter().filter_map(|s| parse_upstream(s)).collect();
    if addrs.is_empty() {
        bail!("no usable upstreams configured");
    }
    let mut set = JoinSet::new();
    for (i, addr) in addrs.into_iter().enumerate() {
        let q = query.clone();
        set.spawn(async move {
            if i > 0 {
                tokio::time::sleep(HEDGE_DELAY * i as u32).await;
            }
            exchange_one(addr, q).await
        });
    }
    let mut last_err = anyhow!("all upstreams failed");
    let mut fallback: Option<Message> = None;
    while let Some(res) = set.join_next().await {
        match res {
            Ok(Ok(resp)) if usable(&resp) => return Ok(resp),
            Ok(Ok(resp)) => fallback = Some(resp),
            Ok(Err(e)) => last_err = e,
            Err(e) => last_err = e.into(),
        }
    }
    fallback.ok_or(last_err)
}

fn usable(m: &Message) -> bool {
    matches!(
        m.response_code(),
        ResponseCode::NoError | ResponseCode::NXDomain
    )
}

async fn exchange_one(addr: SocketAddr, mut query: Message) -> anyhow::Result<Message> {
    let id: u16 = rand::random();
    query.set_id(id);
    let wire = query.to_vec()?;

    let bind: SocketAddr = if addr.is_ipv4() {
        "0.0.0.0:0".parse()?
    } else {
        "[::]:0".parse()?
    };
    let sock = UdpSocket::bind(bind).await?;
    sock.connect(addr).await?;
    sock.send(&wire).await?;
    let mut buf = vec![0u8; 4096];
    let resp = timeout(QUERY_TIMEOUT, async {
        loop {
            let n = sock.recv(&mut buf).await?;
            if let Ok(m) = Message::from_vec(&buf[..n])
                && m.id() == id
                && same_question(&query, &m)
            {
                return Ok::<_, anyhow::Error>(m);
            }
        }
    })
    .await
    .with_context(|| format!("timeout from {addr}"))??;

    if resp.truncated() {
        return exchange_tcp(addr, &wire, id).await;
    }
    Ok(resp)
}

async fn exchange_tcp(addr: SocketAddr, wire: &[u8], id: u16) -> anyhow::Result<Message> {
    timeout(QUERY_TIMEOUT, async {
        let mut s = TcpStream::connect(addr).await?;
        let mut framed = Vec::with_capacity(wire.len() + 2);
        framed.extend_from_slice(&(wire.len() as u16).to_be_bytes());
        framed.extend_from_slice(wire);
        s.write_all(&framed).await?;
        let len = s.read_u16().await? as usize;
        let mut buf = vec![0u8; len];
        s.read_exact(&mut buf).await?;
        let m = Message::from_vec(&buf)?;
        if m.id() != id {
            bail!("tcp answer id mismatch");
        }
        Ok(m)
    })
    .await
    .with_context(|| format!("tcp timeout from {addr}"))?
}

fn same_question(q: &Message, r: &Message) -> bool {
    match (q.queries().first(), r.queries().first()) {
        (Some(a), Some(b)) => {
            a.query_type() == b.query_type()
                && a.name()
                    .to_ascii()
                    .eq_ignore_ascii_case(&b.name().to_ascii())
        }
        _ => false,
    }
}

/// Resolves a hostname to addresses through the upstreams (used by the relay;
/// deliberately bypasses the node's own rules).
pub async fn resolve(
    upstreams: &[String],
    host: &str,
    want_v6: bool,
) -> anyhow::Result<Vec<IpAddr>> {
    let mut out = Vec::new();
    let mut types = vec![RecordType::A];
    if want_v6 {
        types.push(RecordType::AAAA);
    }
    for t in types {
        let name = Name::from_ascii(format!("{host}."))?;
        let mut m = Message::new();
        m.set_message_type(MessageType::Query);
        m.set_op_code(OpCode::Query);
        m.set_recursion_desired(true);
        m.add_query(Query::query(name, t));
        let resp = exchange(upstreams, &m).await?;
        for r in resp.answers() {
            match r.data() {
                RData::A(a) => out.push(IpAddr::V4(a.0)),
                RData::AAAA(a) => out.push(IpAddr::V6(a.0)),
                _ => {}
            }
        }
        if !out.is_empty() {
            break;
        }
    }
    Ok(out)
}
