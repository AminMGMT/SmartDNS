# SmartDNS — Architecture

SmartDNS is a multi-node SmartDNS service platform: a **panel** that manages
admins, resellers, users, profiles and servers, and **nodes** that answer DNS
and relay TLS/HTTP for selected domains. It follows the panel/node split of
PasarGuard, but the data plane is DNS + an SNI relay instead of a VPN core.
Everything is written in Rust.

```
             ┌──────────────────────── Panel (control plane) ────────────────────────┐
             │  REST API · admin/reseller/user model · profiles & service catalog    │
             │  subscription portal · usage accounting · node sync · PostgreSQL      │
             └───────────────┬───────────────────────────────────┬────────────────────┘
                 config ↓ (HTTPS, pinned cert, bearer token)  usage ↑ (polled)
          ┌──────────────────┴──────────┐               ┌────────┴────────────────────┐
          │ Node: DNS :53 + relay 80/443│      ...      │ Node: DNS :53 + relay 80/443│
          └─────────────────────────────┘               └─────────────────────────────┘
                                   Nodes (data plane)
```

## 1. Principles

1. **Nodes never depend on the panel being up.** A node persists the last
   config snapshot it received and serves from it after a restart.
2. **The panel decides, the node enforces.** Quotas, expiry, on-hold and
   reseller limits are evaluated in the panel. The node only receives the
   resulting list of *enabled* identities and what each profile does.
3. **No TLS termination.** The relay reads the SNI (or HTTP `Host`) and copies
   bytes. It never holds keys or plaintext.
4. **Never an open proxy.** The relay only serves known client addresses, and
   only for hostnames that the client's own profile routes through the relay.
   Targets on private, loopback or link-local addresses are refused.
5. **No payments.** Billing is out of scope by decision.

## 2. Repository layout

```
Cargo.toml              workspace
crates/shared           types shared by panel and node (config snapshot, API DTOs)
crates/node             smartdns-node: DNS server, matcher, cache, upstreams, relay, node API
crates/panel            smartdns-panel: REST API, PostgreSQL, sync engine, portal
docker/                 Dockerfiles (one per binary)
deploy/panel            docker-compose.yml + .env.example for the panel
deploy/node             docker-compose.yml for a node
docs/                   this document
```

## 3. Deployment

Both components ship as Docker images and are run with Docker Compose.

| Component | Services | Networking |
| --- | --- | --- |
| Panel | `panel` + `postgres` | bridge network; panel published on its HTTP port (put a TLS reverse proxy in front) |
| Node | `node` | `network_mode: host` — required: the node must see real client addresses (identity, rate limits, accounting all key on them) and must not add a NAT hop to every DNS datagram |

The node image is a static `musl` binary on a minimal base. The same binary also
runs fine under systemd without Docker.

Host prerequisites for a node: port 53 UDP/TCP free (disable the
`systemd-resolved` stub listener), ports 80/443 TCP free, and the node API port
(default `62051/tcp`) reachable from the panel only.

## 4. Identity: how a DNS client becomes a user

Plain DNS carries no credentials, so a node recognises a client in these ways:

| Method | Clients | How |
| --- | --- | --- |
| Registered IP | consoles, TVs, routers, anything with plain DNS | the user binds their public IP in the portal (`POST /sub/{token}/ip`); bounded by the user's device limit |
| DoH token | browsers, Windows, Android apps | `https://<node>/dns-query/<token>` *(phase 2)* |
| DoT/DoQ SNI token | Android Private DNS, iOS profiles | `<token>.dot.<domain>` *(phase 2)* |

The relay sees only the TCP source address. When an encrypted query arrives with
a valid token, the node will bind that source IP to the user for a short lease so
the relay recognises it too *(phase 2)*.

`public_mode` on a node serves anonymous clients with the node's default
profile (useful for testing; off by default).

## 5. Node

### 5.1 DNS pipeline

```
query ─► identify client ─► rate limit ─► match qname in profile ─┬─ proxy   ─► answer with node IP
                                                                   ├─ block   ─► 0.0.0.0 / :: or NXDOMAIN
                                                                   ├─ rewrite ─► fixed address
                                                                   └─ direct / no match ─► cache ─► upstreams
```

- **Proxy**: `A` → the node's public IPv4. `AAAA` → the node's public IPv6 if
  set, otherwise an empty `NOERROR` (so clients cannot route around the relay
  over IPv6). `HTTPS`/`SVCB` → empty `NOERROR` (no QUIC/ECH hints that bypass the
  relay). Other types are forwarded.
- **Matching**: suffix match on labels, most specific rule wins. A rule
  `example.com` covers `example.com` and every subdomain.
- **Cache**: keyed by `(name, type, class)`, TTL clamped to `[min_ttl, max_ttl]`,
  bounded size; the stored message gets the client's query ID on the way out.
- **Upstreams**: plain UDP (TCP on truncation) to a configured list; the first
  is asked, the next is hedged in after a short delay, first valid answer wins.

### 5.2 Relay

- Listens on `:443` (TLS, reads SNI from the ClientHello) and `:80` (reads the
  HTTP `Host` header).
- Checks: source IP belongs to an enabled user (or `public_mode`); the hostname
  is a *proxy* rule in that user's profile; the target resolves (via upstreams,
  not via the node's own rules) to a public address.
- Copies bytes both ways with an idle timeout; counts upload/download per user.

### 5.3 Usage accounting

Per user the node keeps cumulative `(up, down)` counters since process start,
tagged with a random **epoch** that changes on every start. The panel stores the
last `(epoch, up, down)` it saw per `(node, user)` and adds the difference. A lost
poll response therefore loses nothing, and a node restart is detected by the
epoch change. Usage is multiplied by the node's *usage coefficient* in the panel.

### 5.4 Node API (panel → node)

HTTPS with a self-signed certificate generated on first start. The panel pins its
SHA-256 fingerprint when the node is added. Requests carry
`Authorization: Bearer <node secret>`; the secret is generated on first start and
printed by `smartdns-node info`.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/v1/status` | version, uptime, epoch, applied config version, counters |
| `PUT` | `/v1/config` | replace the full config snapshot (persisted, applied without restart) |
| `GET` | `/v1/usage` | cumulative per-user counters with the epoch |

### 5.5 Node config snapshot

```jsonc
{
  "version": 42,
  "public_ipv4": "203.0.113.10",
  "public_ipv6": null,
  "upstreams": ["1.1.1.1:53", "8.8.8.8:53"],
  "public_mode": false,
  "default_profile": 1,
  "block_mode": "zero_ip",          // or "nxdomain"
  "profiles": [
    { "id": 1, "rules": [ { "pattern": "playstation.net", "action": "proxy" },
                          { "pattern": "ads.example",     "action": "block" },
                          { "pattern": "nas.home",        "action": { "rewrite": "10.0.0.5" } } ] }
  ],
  "users": [ { "id": 7, "profile": 1, "ips": ["198.51.100.4"], "tokens": ["k3x..."] } ]
}
```

Only enabled users are sent. Service catalogs are flattened into rules by the panel.

## 6. Panel

### 6.1 Data model (PostgreSQL)

| Table | Key fields |
| --- | --- |
| `admins` | username, password hash (argon2), `is_sudo`, reseller limits (`max_users`, `max_data_bytes`), `disabled` |
| `users` | username, owner admin, `status` (active/disabled/limited/expired/on_hold), `data_limit`, `used_bytes`, `expire_at`, `on_hold_seconds`, `reset_strategy`, `device_limit`, profile, subscription token, note |
| `user_ips` | user, ip, created — the registered addresses |
| `nodes` | name, api address, secret, pinned cert fingerprint, public IPs, usage coefficient, last status |
| `node_usage_cursor` | node, user, epoch, last up/down |
| `usage_daily` | user, node, day, up, down |
| `services` | catalog entry: name, category, domains |
| `profiles` | name, plus `profile_services` (service + action) and `profile_rules` (custom rules) |

### 6.2 Users

Mirrors what PasarGuard users expect: data limit, expiry, **on hold** (expiry
starts at first use), periodic reset (`no_reset`, `day`, `week`, `month`,
`year`), device limit (= registered IPs), enable/disable, reset usage,
regenerate subscription token.

### 6.3 Admins and resellers

- **Sudo admins** manage everything: nodes, profiles, services, all admins.
- **Admins (resellers)** see and manage only their own users, within their limits.

### 6.4 Sync engine

A background loop, every few seconds:
1. Build the snapshot (enabled users → node entries, profiles flattened).
   If its content changed, bump the version.
2. Push it to every node whose applied version is behind.
3. Poll usage from each node, apply deltas × coefficient to users and to
   `usage_daily`.
4. Re-evaluate statuses (limit reached, expired, on-hold started, periodic
   reset); a status change dirties the snapshot.

### 6.5 Subscription portal

`/sub/{token}`: account status, usage, expiry, the DNS addresses of every node,
and setup guides. `POST /sub/{token}/ip` binds the caller's address (or a given
address), within the device limit.

## 7. Phases

| Phase | Scope |
| --- | --- |
| **1 — core** | node DNS (UDP/TCP), matcher, cache, upstreams, SNI/HTTP relay, IP identity, usage counters, node API, persisted snapshot; panel API with admins, users, nodes, profiles, services, sync engine, portal JSON; Docker images and compose |
| 2 — encrypted DNS | DoH/DoT/DoQ listeners on nodes, token identity with IP leases, ACME certificates |
| 3 — dashboard | React admin/reseller dashboard and HTML portal with device guides |
| 4 — multi-hop | Iran relay → foreign exit chaining, per-profile exit selection |
| 5 — operations | Telegram notifications, statistics charts, backups, CLI/TUI, metrics export |
| 6 — filtering | blocklist subscriptions, ad-block presets, per-device profiles |
