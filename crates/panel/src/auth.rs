//! Admin authentication: argon2 password hashes, HS256 bearer tokens, API keys,
//! TOTP, and the per-role permissions and limits of reseller admins.

use std::collections::HashMap;

use argon2::password_hash::SaltString;
use argon2::password_hash::rand_core::OsRng;
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier};
use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use hmac::{Hmac, Mac};
use jsonwebtoken::{DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::AppState;
use crate::error::ApiError;

const TOKEN_TTL_SECS: i64 = 24 * 3600;
/// API keys start with this, so the extractor can tell them from session tokens.
pub const API_KEY_PREFIX: &str = "sdk_";

pub struct JwtKeys {
    enc: EncodingKey,
    dec: DecodingKey,
}

impl JwtKeys {
    pub fn new(secret: &[u8]) -> Self {
        Self {
            enc: EncodingKey::from_secret(secret),
            dec: DecodingKey::from_secret(secret),
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Claims {
    sub: String,
    /// Admin id; tokens die with the account.
    aid: i64,
    exp: i64,
}

pub fn hash_password(pw: &str) -> anyhow::Result<String> {
    let salt = SaltString::generate(&mut OsRng);
    Ok(Argon2::default()
        .hash_password(pw.as_bytes(), &salt)
        .map_err(|e| anyhow::anyhow!("hashing password: {e}"))?
        .to_string())
}

pub fn verify_password(pw: &str, hash: &str) -> bool {
    PasswordHash::new(hash)
        .is_ok_and(|h| Argon2::default().verify_password(pw.as_bytes(), &h).is_ok())
}

pub fn issue_token(keys: &JwtKeys, admin_id: i64, username: &str) -> anyhow::Result<String> {
    let claims = Claims {
        sub: username.to_string(),
        aid: admin_id,
        exp: chrono::Utc::now().timestamp() + TOKEN_TTL_SECS,
    };
    Ok(jsonwebtoken::encode(
        &Header::default(),
        &claims,
        &keys.enc,
    )?)
}

pub fn sha256_hex(s: &str) -> String {
    hex::encode(Sha256::digest(s.as_bytes()))
}

// ------------------------------------------------------------------ TOTP (RFC 6238)

/// A new random secret, base32 without padding (what authenticator apps expect).
pub fn totp_new_secret() -> String {
    let b: [u8; 20] = rand::random();
    data_encoding::BASE32_NOPAD.encode(&b)
}

fn totp_at(secret: &[u8], step: u64) -> u32 {
    let mut mac = Hmac::<sha1::Sha1>::new_from_slice(secret).expect("any key length");
    mac.update(&step.to_be_bytes());
    let h = mac.finalize().into_bytes();
    let off = (h[19] & 0x0f) as usize;
    let bin = u32::from_be_bytes([h[off] & 0x7f, h[off + 1], h[off + 2], h[off + 3]]);
    bin % 1_000_000
}

/// Checks a 6-digit code against the current 30 s step and one step either side.
pub fn totp_verify(secret_b32: &str, code: &str) -> bool {
    let code = code.trim().replace(' ', "");
    let (Ok(given), true) = (code.parse::<u32>(), code.len() == 6) else {
        return false;
    };
    let Ok(secret) = data_encoding::BASE32_NOPAD.decode(secret_b32.as_bytes()) else {
        return false;
    };
    let now = chrono::Utc::now().timestamp().max(0) as u64 / 30;
    [now.saturating_sub(1), now, now + 1]
        .iter()
        .any(|s| totp_at(&secret, *s) == given)
}

// ------------------------------------------------------------------ roles

/// Every permission a role can grant or withhold. Unset keys fall back to
/// [`default_permission`].
pub const PERMISSIONS: &[(&str, &str)] = &[
    ("users.create", "Create users"),
    ("users.update", "Edit users"),
    ("users.delete", "Delete users"),
    ("users.reset_usage", "Reset data usage"),
    ("users.revoke_sub", "Revoke subscription links"),
    ("users.bulk", "Bulk actions"),
    ("users.set_owner", "Move users to another admin"),
    ("templates.view", "Use templates"),
    ("api_keys", "Create API keys"),
];

pub fn default_permission(key: &str) -> bool {
    key != "users.set_owner"
}

/// What a reseller may give their users. `None` means no restriction.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RoleLimits {
    pub data_limit_min: Option<i64>,
    pub data_limit_max: Option<i64>,
    pub expire_days_min: Option<i32>,
    pub expire_days_max: Option<i32>,
    pub device_limit_max: Option<i32>,
    pub allowed_profile_ids: Option<Vec<i64>>,
    pub allowed_template_ids: Option<Vec<i64>>,
    /// Nodes this role's users may use; `None` means every node.
    #[serde(default)]
    pub allowed_node_ids: Option<Vec<i64>>,
    #[serde(default)]
    pub require_template: bool,
    pub allow_reset_strategy: Option<bool>,
    pub allow_next_plan: Option<bool>,
    pub allow_on_hold: Option<bool>,
}

/// The authenticated admin making a request.
#[derive(Debug, Clone)]
pub struct AuthAdmin {
    pub id: i64,
    pub is_sudo: bool,
    pub permissions: HashMap<String, bool>,
    pub limits: RoleLimits,
    /// Signed in with an API key rather than a password.
    pub via_api_key: bool,
}

impl AuthAdmin {
    pub fn require_sudo(&self) -> Result<(), ApiError> {
        if self.is_sudo {
            Ok(())
        } else {
            Err(ApiError::Forbidden)
        }
    }

    pub fn can(&self, perm: &str) -> bool {
        self.is_sudo
            || self
                .permissions
                .get(perm)
                .copied()
                .unwrap_or_else(|| default_permission(perm))
    }

    pub fn require(&self, perm: &str) -> Result<(), ApiError> {
        if self.can(perm) {
            Ok(())
        } else {
            Err(ApiError::Forbidden)
        }
    }

    /// `None` for sudo admins, who see every user; otherwise the admin's own id.
    pub fn owner_scope(&self) -> Option<i64> {
        (!self.is_sudo).then_some(self.id)
    }
}

type AdminAuthRow = (
    i64,
    bool,
    bool,
    Option<sqlx::types::Json<HashMap<String, bool>>>,
    Option<sqlx::types::Json<RoleLimits>>,
);

impl FromRequestParts<AppState> for AuthAdmin {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let token = parts
            .headers
            .get(axum::http::header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .ok_or(ApiError::Unauthorized)?;
        let (admin_id, via_api_key) = if token.starts_with(API_KEY_PREFIX) {
            let row: Option<(i64,)> = sqlx::query_as(
                "UPDATE api_keys SET last_used_at = now()
                 WHERE key_hash = $1 AND NOT revoked AND (expires_at IS NULL OR expires_at > now())
                 RETURNING admin_id",
            )
            .bind(sha256_hex(token))
            .fetch_optional(&state.db)
            .await?;
            (row.ok_or(ApiError::Unauthorized)?.0, true)
        } else {
            let data =
                jsonwebtoken::decode::<Claims>(token, &state.jwt.dec, &Validation::default())
                    .map_err(|_| ApiError::Unauthorized)?;
            (data.claims.aid, false)
        };
        let row: Option<AdminAuthRow> = sqlx::query_as(
            "SELECT a.id, a.is_sudo, a.disabled, r.permissions, r.limits
             FROM admins a LEFT JOIN admin_roles r ON r.id = a.role_id
             WHERE a.id = $1",
        )
        .bind(admin_id)
        .fetch_optional(&state.db)
        .await?;
        match row {
            Some((id, is_sudo, false, perms, limits)) => Ok(AuthAdmin {
                id,
                is_sudo,
                permissions: perms.map(|p| p.0).unwrap_or_default(),
                limits: if is_sudo {
                    RoleLimits::default()
                } else {
                    limits.map(|l| l.0).unwrap_or_default()
                },
                via_api_key,
            }),
            _ => Err(ApiError::Unauthorized),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn totp_rfc6238_vector() {
        // RFC 6238 appendix B, SHA-1, T = 59 s → 94287082 (8 digits) → 287082.
        let secret = b"12345678901234567890";
        assert_eq!(totp_at(secret, 59 / 30), 287082);
    }

    #[test]
    fn permissions_default() {
        let a = AuthAdmin {
            id: 1,
            is_sudo: false,
            permissions: HashMap::from([("users.delete".into(), false)]),
            limits: RoleLimits::default(),
            via_api_key: false,
        };
        assert!(a.can("users.create"));
        assert!(!a.can("users.delete"));
        assert!(!a.can("users.set_owner"));
    }
}
