# App subscription format

The desktop and mobile apps (macOS, Windows, Linux, later phones) take the same
subscription link a user opens in a browser. A browser gets the subscription
page; an app gets JSON listing every server the user's plan allows, so the
user can pick a location or let the app choose one.

This document is the contract between the panel and those apps. Version 1.

## Fetching

```
GET https://panel.example.com/sub/{token}
Accept: application/json
```

The panel answers with JSON when either holds:

- the `Accept` header contains `application/json` and not `text/html`;
- the query string has `format=json` (`/sub/{token}?format=json`).

Otherwise it serves the HTML page. The same JSON is also at
`GET /api/client/{token}`, which never returns HTML.

Optional query parameter:

| Parameter | Meaning |
|-----------|---------|
| `device`  | A device token from [registration](#registering-a-device). The `doh` and `dot` addresses then carry that device's token, and `device` in the body holds its name. An unknown token gets `400`. |

### Response headers

| Header | Value |
|--------|-------|
| `subscription-userinfo` | `upload=0; download=<used bytes>; total=<limit bytes, 0 = none>; expire=<unix seconds, 0 = never>` |
| `profile-update-interval` | Hours between refreshes; currently `12`. |
| `cache-control` | `no-store` |

### Body

```json
{
  "format": "smartdns-subscription",
  "version": 1,
  "title": "SmartDNS",
  "support_url": "https://t.me/example",
  "update_interval_hours": 12,
  "user": {
    "username": "sara",
    "status": "active",
    "used_bytes": 1842147483,
    "data_limit": 53687091200,
    "expire_at": "2027-01-04T00:00:00Z",
    "reset_strategy": "month",
    "device_limit": 3,
    "on_hold_duration_secs": null
  },
  "device": "Sara's MacBook",
  "servers": [
    {
      "id": 1,
      "name": "Frankfurt",
      "country": "DE",
      "ipv4": "203.0.113.10",
      "ipv6": "2001:db8::10",
      "doh": "https://de.dns.example.com/dns-query/<token>",
      "dot": "<token>.de.dns.example.com",
      "available": true
    },
    {
      "id": 3,
      "name": "Amsterdam",
      "country": "NL",
      "ipv4": "198.51.100.7",
      "ipv6": null,
      "doh": null,
      "dot": null,
      "available": false
    }
  ]
}
```

| Field | Notes |
|-------|-------|
| `format`, `version` | Check both. A higher `version` may add fields; it will not change the meaning of these. Ignore fields you don't know. |
| `title`, `support_url` | From the panel's subscription page settings. `support_url` may be null. |
| `update_interval_hours` | Same value as the `profile-update-interval` header. |
| `user.status` | `active`, `on_hold`, `disabled`, `limited` or `expired`. Only `active` gets answers from the servers. |
| `user.data_limit`, `user.expire_at`, `user.device_limit` | `null` means no limit. |
| `user.reset_strategy` | `no_reset`, `day`, `week`, `month` or `year`. |
| `user.on_hold_duration_secs` | Set while `status` is `on_hold`: the plan starts on first use and runs this long. |
| `device` | Name of the device named by `?device=`, else `null`. |
| `servers` | Every enabled server the plan allows, sorted by country, then name. Empty when the plan allows none. |
| `servers[].country` | ISO 3166-1 alpha-2, upper case, or `null` when the admin set none. |
| `servers[].ipv4`, `ipv6` | Plain DNS on port 53. These only answer addresses registered on the subscription page (see below). |
| `servers[].doh` | DNS over HTTPS URL, or `null` when the server has no DNS domain. |
| `servers[].dot` | DNS over TLS hostname, port 853, or `null`. |
| `servers[].available` | The panel reaches the server and it is under its own data limit right now. A server can be listed and unavailable; keep it in the list and prefer another. |

## Registering a device

Encrypted DNS works from any network because the token sits in the address.
Each install should register once and keep its own token:

```
POST /api/client/{token}/devices
Content-Type: application/json

{"name": "Sara's MacBook"}
```

```json
{"id": 12, "name": "Sara's MacBook", "token": "<device token>"}
```

- `name` is 1 to 40 characters.
- The token is shown only in this response; store it in the OS keychain.
- At the plan's device limit the panel answers `409` with `{"detail": "device limit reached"}`. The user removes a device on the subscription page and tries again.
- After registering, fetch `/sub/{token}?device=<device token>` (or with `Accept: application/json`) to get `doh` and `dot` addresses for this device.

A device removed on the subscription page stops working at the next sync,
usually within seconds. The app sees `400` on its next fetch with that
`device` and should register again or tell the user.

## Plain DNS and registered addresses

The `ipv4` and `ipv6` resolvers answer only for the network addresses a user
registered. The subscription page does that with
`POST /api/portal/{token}/ip` (empty body registers the caller's address).
At the device limit the oldest address is replaced. An admin can turn
self-registration off; the call then returns `400`.

Apps should prefer `doh` or `dot` when a server has them, and fall back to
plain DNS only after registering the current network.

## Choosing a server

A sensible default for an app:

1. Drop servers with `available: false`.
2. Prefer the one the user picked last, if it is still listed.
3. Otherwise measure a DoH or DNS round trip to each and take the fastest.

Re-read the subscription every `update_interval_hours`, and right away when the
chosen server stops answering: the plan may have run out, or the admin may
have moved the user to other servers.

## Errors

Error bodies are `{"detail": "<message>"}`; the message is meant for people.

| Status | Meaning |
|--------|---------|
| `400` | Bad input, an unknown `device`, or self-registration turned off. |
| `403` | Registering an address on a plan whose device limit is 0. |
| `404` | Unknown subscription token. |
| `409` | Device limit reached. |
