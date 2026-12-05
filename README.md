# SmartDNS

A multi-node SmartDNS platform written in Rust: a **panel** that manages admins,
resellers, users, profiles and servers, and **nodes** that answer DNS and relay
TLS/HTTP for the domains a user's profile routes through them. Think PasarGuard,
but the data plane is DNS + an SNI relay instead of a VPN core.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design and the roadmap.

## Status

Phase 1 (core) works end to end: plain DNS over UDP/TCP, proxy/block/rewrite
rules, caching, the SNI/HTTP relay, IP identity, usage accounting, the panel API
(admins/resellers, users, nodes, services, profiles), the sync engine and the
subscription portal, and the web dashboard served by the panel. Not yet:
DoH/DoT/DoQ, multi-hop exits, notifications.

## Install

### Panel

```bash
cd deploy/panel
cp .env.example .env        # edit every value
docker compose up -d                    # API on 127.0.0.1:8000
docker compose --profile https up -d    # or: with automatic HTTPS for PANEL_DOMAIN
```

### Node (on each DNS server)

Ports 53 (UDP+TCP), 80 and 443 must be free. On Ubuntu, free port 53 first:

```bash
sudo sed -i 's/^#\?DNSStubListener=.*/DNSStubListener=no/' /etc/systemd/resolved.conf
sudo systemctl restart systemd-resolved
```

```bash
cd deploy/node
docker compose up -d
docker compose exec node smartdns-node info   # prints secret + fingerprint for the panel
```

Allow the node API port (62051/tcp) **only from the panel's address**.

## Using the API

```bash
P=https://panel.example.com
TOKEN=$(curl -s $P/api/admin/token -H 'content-type: application/json' \
  -d '{"username":"admin","password":"..."}' | jq -r .access_token)
H="Authorization: Bearer $TOKEN"

# add a node (values from `smartdns-node info`)
curl -s $P/api/nodes -H "$H" -H 'content-type: application/json' -d '{
  "name": "tehran-1", "api_address": "198.51.100.20:62051",
  "secret": "<secret>", "fingerprint": "<fingerprint>",
  "public_ipv4": "198.51.100.20" }'

# create a user: 50 GB, monthly reset, 3 devices
curl -s $P/api/users -H "$H" -H 'content-type: application/json' -d '{
  "username": "ali", "data_limit": 50000000000, "reset_strategy": "month",
  "device_limit": 3, "expire_at": "2027-01-31T00:00:00Z" }'
```

The user opens `subscription_url` (`/sub/<token>`), a page that shows their
usage, the servers' DNS addresses and setup steps per device. Its button calls
`POST /api/portal/<token>/ip`, which registers the address they are calling from
(at the device limit the oldest address is replaced).

| Area | Endpoints |
| --- | --- |
| Auth | `POST /api/admin/token`, `GET /api/admin`, `POST /api/admin/password` |
| Admins (sudo) | `GET/POST /api/admins`, `GET/PUT/DELETE /api/admins/{id}` |
| Users | `GET/POST /api/users`, `GET/PUT/DELETE /api/users/{id}`, `POST /api/users/{id}/reset`, `POST /api/users/{id}/revoke_sub`, `POST /api/users/{id}/ips`, `DELETE /api/users/{id}/ips/{ip}` |
| Nodes (sudo) | `GET/POST /api/nodes`, `GET/PUT/DELETE /api/nodes/{id}` |
| Catalog | `GET/POST /api/services`, `PUT/DELETE /api/services/{id}`, `GET/POST /api/profiles`, `GET/PUT/DELETE /api/profiles/{id}` |
| Settings (sudo) | `GET/PUT /api/settings/node` (upstreams, block mode, public mode, default profile) |
| Stats | `GET /api/system`, `GET /api/system/usage?days=30`, `GET /api/system/alerts` |
| Portal | `GET /api/portal/{token}`, `POST /api/portal/{token}/ip`, `DELETE /api/portal/{token}/ip/{ip}` |

## Development

```bash
cargo test
# a node with a static config, no panel:
cargo run -p smartdns-node -- --data-dir ./data --static-config node.json \
  --dns-listen 127.0.0.1:15353 --tls-listen 127.0.0.1:8443 --http-listen 127.0.0.1:8080
```

The web UI lives in `web/` (Vite, React, Tailwind). With the panel running on
port 8000:

```bash
cd web && npm install && npm run dev     # http://localhost:5173, /api proxied to :8000
npm run build                            # web/dist, served by the panel with PANEL_WEB_DIR=web/dist
```
