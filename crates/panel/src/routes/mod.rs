mod admins;
mod api_keys;
mod catalog;
mod nodes;
mod roles;
mod settings;
pub mod sub;
mod system;
mod templates;
mod users;

use axum::Router;
use axum::routing::{delete, get, post, put};
use serde::{Deserialize, Deserializer};

use crate::AppState;
use crate::error::ApiError;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/admin/token", post(admins::login))
        .route("/api/admin", get(admins::me))
        .route("/api/admin/password", post(admins::change_password))
        .route("/api/admin/totp/setup", post(admins::totp_setup))
        .route("/api/admin/totp/enable", post(admins::totp_enable))
        .route("/api/admin/totp/disable", post(admins::totp_disable))
        .route("/api/setup", get(admins::setup_status).post(admins::setup))
        .route("/api/admins", get(admins::list).post(admins::create))
        .route(
            "/api/admins/{id}",
            get(admins::get_one)
                .put(admins::modify)
                .delete(admins::remove),
        )
        .route("/api/admins/{id}/users", post(admins::users_action))
        .route("/api/admins/{id}/reset", post(admins::reset_usage))
        .route("/api/roles", get(roles::list).post(roles::create))
        .route("/api/roles/permissions", get(roles::catalog))
        .route("/api/roles/{id}", put(roles::modify).delete(roles::remove))
        .route("/api/api_keys", get(api_keys::list).post(api_keys::create))
        .route("/api/api_keys/{id}", delete(api_keys::revoke))
        .route("/api/templates", get(templates::list).post(templates::create))
        .route(
            "/api/templates/{id}",
            put(templates::modify).delete(templates::remove),
        )
        .route("/api/users", get(users::list).post(users::create))
        .route("/api/users/bulk", post(users::bulk))
        .route("/api/users/bulk_create", post(users::bulk_create))
        .route(
            "/api/users/{id}",
            get(users::get_one).put(users::modify).delete(users::remove),
        )
        .route("/api/users/{id}/reset", post(users::reset_usage))
        .route("/api/users/{id}/revoke_sub", post(users::revoke_sub))
        .route("/api/users/{id}/ips", post(users::add_ip))
        .route("/api/users/{id}/ips/{ip}", delete(users::remove_ip))
        .route("/api/users/{id}/devices", post(users::add_device))
        .route("/api/users/{id}/devices/{device}", delete(users::remove_device))
        .route("/api/users/{id}/owner", put(users::set_owner))
        .route("/api/users/{id}/usage", get(users::usage))
        .route("/api/nodes", get(nodes::list).post(nodes::create))
        .route("/api/nodes/brief", get(nodes::brief))
        .route(
            "/api/nodes/{id}",
            get(nodes::get_one).put(nodes::modify).delete(nodes::remove),
        )
        .route("/api/nodes/{id}/reconnect", post(nodes::reconnect))
        .route("/api/nodes/{id}/reset", post(nodes::reset_usage))
        .route("/api/nodes/{id}/logs", get(nodes::logs))
        .route("/api/nodes/{id}/history", get(nodes::history))
        .route(
            "/api/services",
            get(catalog::list_services).post(catalog::create_service),
        )
        .route(
            "/api/services/{id}",
            axum::routing::put(catalog::modify_service).delete(catalog::remove_service),
        )
        .route(
            "/api/profiles",
            get(catalog::list_profiles).post(catalog::create_profile),
        )
        .route(
            "/api/profiles/{id}",
            get(catalog::get_profile)
                .put(catalog::modify_profile)
                .delete(catalog::remove_profile),
        )
        .route(
            "/api/settings/node",
            get(catalog::get_node_settings).put(catalog::put_node_settings),
        )
        .route(
            "/api/settings/subscription",
            get(settings::get_subscription).put(settings::put_subscription),
        )
        .route(
            "/api/settings/cleanup",
            get(settings::get_cleanup).put(settings::put_cleanup),
        )
        .route(
            "/api/settings/health",
            get(settings::get_health).put(settings::put_health),
        )
        .route("/api/system", get(system::stats))
        .route("/api/system/statistics", get(system::statistics))
        .route("/api/system/resources", get(system::resources))
        .route("/api/system/usage", get(system::usage_series))
        .route("/api/system/alerts", get(system::alerts))
        .route("/api/portal/{token}", get(sub::portal))
        .route("/api/portal/{token}/ip", post(sub::bind_ip))
        .route("/api/portal/{token}/ip/{ip}", delete(sub::unbind_ip))
        .route("/api/portal/{token}/devices", post(sub::add_device))
        .route(
            "/api/portal/{token}/devices/{device}",
            delete(sub::remove_device),
        )
        .route("/api/client/{token}", get(sub::client))
        .route("/api/client/{token}/devices", post(sub::client_add_device))
}

/// For PATCH-like updates: absent → `None`, `null` → `Some(None)`, value → `Some(Some(v))`.
pub fn double<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<Option<T>>, D::Error> {
    Ok(Some(Option::deserialize(d)?))
}

pub fn random_token(bytes: usize) -> String {
    let v: Vec<u8> = (0..bytes).map(|_| rand::random::<u8>()).collect();
    hex::encode(v)
}

pub fn validate_name(s: &str, what: &str) -> Result<(), ApiError> {
    let ok = (3..=64).contains(&s.len())
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '@'));
    if ok {
        Ok(())
    } else {
        Err(ApiError::bad(format!(
            "{what} must be 3-64 characters of a-z, 0-9, _ - . @"
        )))
    }
}

/// Parses an IP address into the canonical text form stored in the database.
pub fn canonical_ip(s: &str) -> Result<String, ApiError> {
    let ip: std::net::IpAddr = s
        .trim()
        .parse()
        .map_err(|_| ApiError::bad(format!("{s} is not an IP address")))?;
    let ip = ip.to_canonical();
    if ip.is_unspecified() || ip.is_multicast() {
        return Err(ApiError::bad(format!("{s} cannot be registered")));
    }
    Ok(ip.to_string())
}

/// Validates and normalises a domain pattern (`*.` prefix allowed).
pub fn canonical_domain(s: &str) -> Result<String, ApiError> {
    let d = smartdns_shared::normalize_domain(s);
    let d = d.trim_start_matches("*.").to_string();
    let ok = !d.is_empty()
        && d.len() <= 253
        && d.split('.').all(|l| !l.is_empty() && l.len() <= 63)
        && d.bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'.' || c == b'_');
    if ok {
        Ok(d)
    } else {
        Err(ApiError::bad(format!("{s} is not a valid domain")))
    }
}
