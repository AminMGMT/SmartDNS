CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value JSONB NOT NULL
);

CREATE TABLE admins (
    id             BIGSERIAL PRIMARY KEY,
    username       TEXT NOT NULL UNIQUE,
    password_hash  TEXT NOT NULL,
    is_sudo        BOOLEAN NOT NULL DEFAULT FALSE,
    disabled       BOOLEAN NOT NULL DEFAULT FALSE,
    max_users      INTEGER,           -- NULL: unlimited
    max_data_bytes BIGINT,            -- NULL: unlimited; cap on the sum of its users' usage
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE services (
    id         BIGSERIAL PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE,
    category   TEXT NOT NULL DEFAULT 'general',
    domains    TEXT[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE profiles (
    id          BIGSERIAL PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    rules       JSONB NOT NULL DEFAULT '[]',  -- custom rules, applied after services
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE profile_services (
    profile_id BIGINT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    service_id BIGINT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
    action     TEXT NOT NULL CHECK (action IN ('proxy', 'block', 'direct')),
    PRIMARY KEY (profile_id, service_id)
);

CREATE TABLE users (
    id                    BIGSERIAL PRIMARY KEY,
    username              TEXT NOT NULL UNIQUE,
    admin_id              BIGINT REFERENCES admins(id) ON DELETE SET NULL,
    profile_id            BIGINT REFERENCES profiles(id) ON DELETE SET NULL,
    status                TEXT NOT NULL DEFAULT 'active'
                          CHECK (status IN ('active', 'disabled', 'limited', 'expired', 'on_hold')),
    data_limit            BIGINT,
    used_bytes            BIGINT NOT NULL DEFAULT 0,
    lifetime_used_bytes   BIGINT NOT NULL DEFAULT 0,
    expire_at             TIMESTAMPTZ,
    on_hold_duration_secs BIGINT,
    reset_strategy        TEXT NOT NULL DEFAULT 'no_reset'
                          CHECK (reset_strategy IN ('no_reset', 'day', 'week', 'month', 'year')),
    last_reset_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    device_limit          INTEGER,
    sub_token             TEXT NOT NULL UNIQUE,
    dns_token             TEXT NOT NULL UNIQUE,
    note                  TEXT NOT NULL DEFAULT '',
    online_at             TIMESTAMPTZ,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX users_admin ON users(admin_id);
CREATE INDEX users_status ON users(status);

CREATE TABLE user_ips (
    user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ip         TEXT NOT NULL UNIQUE,          -- one address belongs to one user
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, ip)
);

CREATE TABLE nodes (
    id                BIGSERIAL PRIMARY KEY,
    name              TEXT NOT NULL UNIQUE,
    api_address       TEXT NOT NULL,           -- host:port of the node API
    secret            TEXT NOT NULL,
    fingerprint       TEXT NOT NULL,           -- hex SHA-256 of the node certificate
    public_ipv4       TEXT,
    public_ipv6       TEXT,
    usage_coefficient DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    disabled          BOOLEAN NOT NULL DEFAULT FALSE,
    status            TEXT NOT NULL DEFAULT 'connecting',
    message           TEXT,
    applied_version   BIGINT NOT NULL DEFAULT 0,
    node_version      TEXT,
    last_seen_at      TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE node_usage_cursor (
    node_id BIGINT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    user_id BIGINT NOT NULL,
    epoch   TEXT NOT NULL,
    up      BIGINT NOT NULL,
    down    BIGINT NOT NULL,
    PRIMARY KEY (node_id, user_id)
);

CREATE TABLE usage_daily (
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    node_id BIGINT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    day     DATE NOT NULL,
    up      BIGINT NOT NULL DEFAULT 0,
    down    BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, node_id, day)
);
