-- Plans, bulk work, roles, API keys, node history, 2FA and per-device DNS tokens.

-- ---------------------------------------------------------------- admin roles
-- permissions: {"users.create": true, ...}; a missing key means allowed for resellers.
-- limits: {"data_limit_min", "data_limit_max", "expire_days_min", "expire_days_max",
--          "device_limit_max", "allowed_profile_ids", "allowed_template_ids",
--          "require_template", "allow_reset_strategy", "allow_next_plan", "allow_on_hold"}
CREATE TABLE admin_roles (
    id          BIGSERIAL PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    permissions JSONB NOT NULL DEFAULT '{}',
    limits      JSONB NOT NULL DEFAULT '{}',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE admins
    ADD COLUMN role_id      BIGINT REFERENCES admin_roles(id) ON DELETE SET NULL,
    ADD COLUMN used_offset  BIGINT NOT NULL DEFAULT 0,   -- subtracted from usage after an admin reset
    ADD COLUMN totp_secret  TEXT,
    ADD COLUMN totp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN note         TEXT NOT NULL DEFAULT '',
    ADD COLUMN last_login_at TIMESTAMPTZ;

-- ---------------------------------------------------------------- user templates
CREATE TABLE user_templates (
    id              BIGSERIAL PRIMARY KEY,
    name            TEXT NOT NULL UNIQUE,
    data_limit      BIGINT,                 -- NULL: unlimited
    duration_days   INTEGER,                -- NULL: never expires
    start_on_first_use BOOLEAN NOT NULL DEFAULT FALSE,
    reset_strategy  TEXT NOT NULL DEFAULT 'no_reset'
                    CHECK (reset_strategy IN ('no_reset', 'day', 'week', 'month', 'year')),
    device_limit    INTEGER,
    profile_id      BIGINT REFERENCES profiles(id) ON DELETE SET NULL,
    username_prefix TEXT NOT NULL DEFAULT '',
    username_suffix TEXT NOT NULL DEFAULT '',
    disabled        BOOLEAN NOT NULL DEFAULT FALSE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- users
ALTER TABLE users
    ADD COLUMN template_id       BIGINT REFERENCES user_templates(id) ON DELETE SET NULL,
    -- {"template_id": 1} or {"data_limit": n, "duration_days": n}, plus "add_remaining": bool
    ADD COLUMN next_plan         JSONB,
    ADD COLUMN auto_delete_days  INTEGER,       -- delete this many days after expiring or running out
    ADD COLUMN on_hold_timeout   TIMESTAMPTZ,   -- an on-hold account starts at this time even if unused
    ADD COLUMN status_changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ADD COLUMN edited_at         TIMESTAMPTZ;

CREATE FUNCTION users_status_changed() RETURNS trigger AS $$
BEGIN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
        NEW.status_changed_at := now();
    END IF;
    RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER users_status_changed BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION users_status_changed();

CREATE INDEX users_expire ON users(expire_at);
CREATE INDEX users_profile ON users(profile_id);
CREATE INDEX usage_daily_day ON usage_daily(day);

-- Devices that identify themselves with a token (DNS over HTTPS / TLS) instead of an IP.
CREATE TABLE user_devices (
    id           BIGSERIAL PRIMARY KEY,
    user_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    token        TEXT NOT NULL UNIQUE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX user_devices_user ON user_devices(user_id);

-- ---------------------------------------------------------------- API keys
CREATE TABLE api_keys (
    id           BIGSERIAL PRIMARY KEY,
    admin_id     BIGINT NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    prefix       TEXT NOT NULL,               -- first characters, shown in lists
    key_hash     TEXT NOT NULL UNIQUE,        -- hex SHA-256 of the full key
    expires_at   TIMESTAMPTZ,
    last_used_at TIMESTAMPTZ,
    revoked      BOOLEAN NOT NULL DEFAULT FALSE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- nodes
ALTER TABLE nodes
    ADD COLUMN data_limit     BIGINT,          -- NULL: unlimited; traffic through this node
    ADD COLUMN used_bytes     BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN reset_strategy TEXT NOT NULL DEFAULT 'no_reset'
                              CHECK (reset_strategy IN ('no_reset', 'day', 'week', 'month', 'year')),
    ADD COLUMN last_reset_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    ADD COLUMN dns_domain     TEXT,            -- hostname for DNS over HTTPS / TLS on this node
    ADD COLUMN fail_count     INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN ok_count       INTEGER NOT NULL DEFAULT 0;

-- One row per node per minute, for the statistics page.
CREATE TABLE node_stats_history (
    node_id      BIGINT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    at           TIMESTAMPTZ NOT NULL,
    qps          REAL NOT NULL DEFAULT 0,
    cache_hit_rate REAL NOT NULL DEFAULT 0,
    refused      BIGINT NOT NULL DEFAULT 0,
    relay_active INTEGER NOT NULL DEFAULT 0,
    latency_ms   INTEGER NOT NULL DEFAULT 0,
    cpu          REAL,
    mem_used     BIGINT,
    mem_total    BIGINT,
    PRIMARY KEY (node_id, at)
);
CREATE INDEX node_stats_history_at ON node_stats_history(at);
