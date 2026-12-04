//! Admin authentication: argon2 password hashes and HS256 bearer tokens.

use argon2::password_hash::SaltString;
use argon2::password_hash::rand_core::OsRng;
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier};
use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use jsonwebtoken::{DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};

use crate::AppState;
use crate::error::ApiError;

const TOKEN_TTL_SECS: i64 = 24 * 3600;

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

/// The authenticated admin making a request.
#[derive(Debug, Clone)]
pub struct AuthAdmin {
    pub id: i64,
    pub is_sudo: bool,
}

impl AuthAdmin {
    pub fn require_sudo(&self) -> Result<(), ApiError> {
        if self.is_sudo {
            Ok(())
        } else {
            Err(ApiError::Forbidden)
        }
    }
}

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
        let data = jsonwebtoken::decode::<Claims>(token, &state.jwt.dec, &Validation::default())
            .map_err(|_| ApiError::Unauthorized)?;
        let row: Option<(i64, bool, bool)> =
            sqlx::query_as("SELECT id, is_sudo, disabled FROM admins WHERE id = $1")
                .bind(data.claims.aid)
                .fetch_optional(&state.db)
                .await?;
        match row {
            Some((id, is_sudo, false)) => Ok(AuthAdmin { id, is_sudo }),
            _ => Err(ApiError::Unauthorized),
        }
    }
}
