//! Server-side RS256 verification for Cloudflare Access JWT assertions (ADR 0015).
//!
//! When `DRAWTRAIL_CF_ACCESS_TEAM` and `DRAWTRAIL_CF_ACCESS_AUD` are set, proxied requests must
//! carry a valid `Cf-Access-Jwt-Assertion` signed by the team's JWKS keys. Verified `email` and
//! `common_name` claims become the authoritative caller identity so a misconfigured Access policy
//! fails closed instead of trusting raw headers.

use std::{
    fmt, io,
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use ring::signature::{RSA_PKCS1_2048_8192_SHA256, RsaPublicKeyComponents};
use serde::Deserialize;
use tokio::sync::RwLock;

/// Clock skew tolerated when checking `exp` and `nbf`, in seconds.
const CLOCK_SKEW_SECS: u64 = 60;
/// How long fetched JWKS keys stay fresh before a background refresh is needed.
const JWKS_TTL: Duration = Duration::from_secs(3600);
/// Minimum interval between JWKS refreshes triggered by an unknown `kid`.
const JWKS_REFRESH_COOLDOWN: Duration = Duration::from_secs(30);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const READ_TIMEOUT: Duration = Duration::from_secs(10);
/// Upper bound on a JWKS response body.
const MAX_JWKS_BYTES: usize = 256 * 1024;
/// Upper bound on an assertion header size.
const MAX_JWT_BYTES: usize = 16 * 1024;

/// Configuration for verifying Cloudflare Access JWTs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CfAccessConfig {
    /// Cloudflare Zero Trust team subdomain (`<team>.cloudflareaccess.com`).
    pub team: String,
    /// Application Audience (AUD) tag from the Access Self-Hosted application.
    pub aud: String,
}

impl CfAccessConfig {
    /// Validates `team` (single DNS label: lowercase ASCII alphanumeric or `-`, not leading or
    /// trailing `-`, 1..=63 chars) and non-empty `aud`.
    pub fn new(team: &str, aud: &str) -> Result<Self, &'static str> {
        let team = team.trim().to_ascii_lowercase();
        let aud = aud.trim();
        let valid_team = (1..=63).contains(&team.len())
            && !team.starts_with('-')
            && !team.ends_with('-')
            && team
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
        if !valid_team {
            return Err("DRAWTRAIL_CF_ACCESS_TEAM");
        }
        if aud.is_empty() {
            return Err("DRAWTRAIL_CF_ACCESS_AUD");
        }
        Ok(Self {
            team,
            aud: aud.to_owned(),
        })
    }

    pub fn issuer(&self) -> String {
        format!("https://{}.cloudflareaccess.com", self.team)
    }

    pub fn certs_url(&self) -> String {
        format!("{}/cdn-cgi/access/certs", self.issuer())
    }
}

/// An RSA public key from a JWKS document.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RsaJwk {
    pub kid: String,
    pub n: Vec<u8>,
    pub e: Vec<u8>,
}

impl RsaJwk {
    /// Parses `(n, e)` from a PKCS#1 `RSAPublicKey` DER sequence (as returned by
    /// `ring::rsa::PublicKey::as_ref`). Used in tests.
    pub fn from_pkcs1_der(kid: impl Into<String>, der: &[u8]) -> Option<Self> {
        fn read_tlv(bytes: &[u8], expected_tag: u8) -> Option<(&[u8], &[u8])> {
            let (&tag, rest) = bytes.split_first()?;
            if tag != expected_tag {
                return None;
            }
            let (&first_len, rest) = rest.split_first()?;
            let (len, rest) = if first_len & 0x80 == 0 {
                (usize::from(first_len), rest)
            } else {
                let count = usize::from(first_len & 0x7f);
                if count == 0 || count > 4 || rest.len() < count {
                    return None;
                }
                let mut len = 0usize;
                for &b in &rest[..count] {
                    len = (len << 8) | usize::from(b);
                }
                (len, &rest[count..])
            };
            rest.split_at_checked(len)
        }
        let (seq, _) = read_tlv(der, 0x30)?;
        let (n_raw, rest) = read_tlv(seq, 0x02)?;
        let (e_raw, _) = read_tlv(rest, 0x02)?;
        let strip = |b: &[u8]| {
            b.iter()
                .skip_while(|&&x| x == 0)
                .copied()
                .collect::<Vec<u8>>()
        };
        let (n, e) = (strip(n_raw), strip(e_raw));
        if n.is_empty() || e.is_empty() {
            return None;
        }
        Some(Self {
            kid: kid.into(),
            n,
            e,
        })
    }
}

/// Identity extracted from a verified Cloudflare Access JWT assertion.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct VerifiedClaims {
    /// Authenticated user email, trimmed and ASCII-lowercased.
    pub email: Option<String>,
    /// Service token Common Name (Client ID), trimmed.
    pub common_name: Option<String>,
}

/// Verification failure reason. Never includes raw tokens or secret material.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JwtError {
    Malformed,
    UnsupportedAlgorithm,
    UnknownKey,
    InvalidSignature,
    InvalidClaims,
    Expired,
    NotYetValid,
    JwksUnavailable,
}

impl fmt::Display for JwtError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let code = match self {
            Self::Malformed => "malformed",
            Self::UnsupportedAlgorithm => "unsupported_algorithm",
            Self::UnknownKey => "unknown_key",
            Self::InvalidSignature => "invalid_signature",
            Self::InvalidClaims => "invalid_claims",
            Self::Expired => "expired",
            Self::NotYetValid => "not_yet_valid",
            Self::JwksUnavailable => "jwks_unavailable",
        };
        f.write_str(code)
    }
}

#[derive(Debug, Deserialize)]
struct JwtHeader {
    alg: Option<String>,
    kid: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum Audience {
    One(String),
    Many(Vec<String>),
}

impl Audience {
    fn contains(&self, expected: &str) -> bool {
        match self {
            Self::One(value) => value == expected,
            Self::Many(values) => values.iter().any(|value| value == expected),
        }
    }
}

#[derive(Debug, Deserialize)]
struct JwtPayload {
    iss: Option<String>,
    aud: Option<Audience>,
    exp: Option<u64>,
    nbf: Option<u64>,
    email: Option<String>,
    common_name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct JwksDocument {
    keys: Vec<JwkEntry>,
}

#[derive(Debug, Deserialize)]
struct JwkEntry {
    kty: Option<String>,
    kid: Option<String>,
    alg: Option<String>,
    n: Option<String>,
    e: Option<String>,
}

#[derive(Debug)]
struct JwksCache {
    keys: Vec<RsaJwk>,
    fetched_at: Option<Instant>,
    last_attempt: Option<Instant>,
}

struct Inner {
    issuer: String,
    aud: String,
    certs_url: Option<String>,
    client: Option<reqwest::Client>,
    cache: RwLock<JwksCache>,
}

impl fmt::Debug for Inner {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CfAccessVerifier")
            .field("issuer", &self.issuer)
            .field("aud", &self.aud)
            .field("has_certs_url", &self.certs_url.is_some())
            .finish()
    }
}

/// Verifies Cloudflare Access RS256 JWT assertions against cached JWKS keys.
#[derive(Debug, Clone)]
pub struct CfAccessVerifier {
    inner: Arc<Inner>,
}

impl CfAccessVerifier {
    /// Verifier configured from `DRAWTRAIL_CF_ACCESS_TEAM` and `DRAWTRAIL_CF_ACCESS_AUD`.
    pub fn new(config: &CfAccessConfig) -> Result<Self, io::Error> {
        Self::with_certs_url(config.issuer(), config.aud.clone(), config.certs_url())
    }

    /// Verifier that fetches JWKS from `certs_url` (useful for tests with a local mock server).
    pub fn with_certs_url(
        issuer: String,
        aud: String,
        certs_url: String,
    ) -> Result<Self, io::Error> {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let client = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .read_timeout(READ_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(io::Error::other)?;
        Ok(Self {
            inner: Arc::new(Inner {
                issuer: issuer.trim_end_matches('/').to_owned(),
                aud,
                certs_url: Some(certs_url),
                client: Some(client),
                cache: RwLock::new(JwksCache {
                    keys: Vec::new(),
                    fetched_at: None,
                    last_attempt: None,
                }),
            }),
        })
    }

    /// Verifier using a fixed set of RSA public keys (for deterministic unit/API tests).
    pub fn with_static_keys(issuer: String, aud: String, keys: Vec<RsaJwk>) -> Self {
        Self {
            inner: Arc::new(Inner {
                issuer: issuer.trim_end_matches('/').to_owned(),
                aud,
                certs_url: None,
                client: None,
                cache: RwLock::new(JwksCache {
                    keys,
                    fetched_at: Some(Instant::now()),
                    last_attempt: None,
                }),
            }),
        }
    }

    /// Verifies `token` and returns the authenticated claims.
    pub async fn verify(&self, token: &str) -> Result<VerifiedClaims, JwtError> {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| JwtError::InvalidClaims)?
            .as_secs();
        self.verify_at(token, now).await
    }

    async fn verify_at(&self, token: &str, now_unix: u64) -> Result<VerifiedClaims, JwtError> {
        let token = token.trim();
        if token.is_empty() || token.len() > MAX_JWT_BYTES {
            return Err(JwtError::Malformed);
        }
        let mut parts = token.split('.');
        let (Some(header_b64), Some(payload_b64), Some(sig_b64), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err(JwtError::Malformed);
        };
        if header_b64.is_empty() || payload_b64.is_empty() || sig_b64.is_empty() {
            return Err(JwtError::Malformed);
        }

        let header_bytes = URL_SAFE_NO_PAD
            .decode(header_b64)
            .map_err(|_| JwtError::Malformed)?;
        let header: JwtHeader =
            serde_json::from_slice(&header_bytes).map_err(|_| JwtError::Malformed)?;
        if header.alg.as_deref() != Some("RS256") {
            return Err(JwtError::UnsupportedAlgorithm);
        }
        let kid = header
            .kid
            .as_deref()
            .map(str::trim)
            .filter(|k| !k.is_empty())
            .ok_or(JwtError::Malformed)?;

        let signature = URL_SAFE_NO_PAD
            .decode(sig_b64)
            .map_err(|_| JwtError::Malformed)?;
        let key = self.find_key(kid).await?;

        let signing_input_len = header_b64.len() + 1 + payload_b64.len();
        let mut signing_input = Vec::with_capacity(signing_input_len);
        signing_input.extend_from_slice(header_b64.as_bytes());
        signing_input.push(b'.');
        signing_input.extend_from_slice(payload_b64.as_bytes());

        RsaPublicKeyComponents {
            n: key.n.as_slice(),
            e: key.e.as_slice(),
        }
        .verify(&RSA_PKCS1_2048_8192_SHA256, &signing_input, &signature)
        .map_err(|_| JwtError::InvalidSignature)?;

        let payload_bytes = URL_SAFE_NO_PAD
            .decode(payload_b64)
            .map_err(|_| JwtError::Malformed)?;
        let payload: JwtPayload =
            serde_json::from_slice(&payload_bytes).map_err(|_| JwtError::InvalidClaims)?;

        let issuer = payload
            .iss
            .as_deref()
            .map(|value| value.trim_end_matches('/'))
            .ok_or(JwtError::InvalidClaims)?;
        if issuer != self.inner.issuer {
            return Err(JwtError::InvalidClaims);
        }
        if !payload
            .aud
            .as_ref()
            .is_some_and(|aud| aud.contains(&self.inner.aud))
        {
            return Err(JwtError::InvalidClaims);
        }
        let exp = payload.exp.ok_or(JwtError::InvalidClaims)?;
        if now_unix > exp.saturating_add(CLOCK_SKEW_SECS) {
            return Err(JwtError::Expired);
        }
        if let Some(nbf) = payload.nbf
            && now_unix.saturating_add(CLOCK_SKEW_SECS) < nbf
        {
            return Err(JwtError::NotYetValid);
        }

        let email = payload
            .email
            .map(|value| value.trim().to_ascii_lowercase())
            .filter(|value| !value.is_empty());
        let common_name = payload
            .common_name
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty());

        Ok(VerifiedClaims { email, common_name })
    }

    async fn find_key(&self, kid: &str) -> Result<RsaJwk, JwtError> {
        {
            let cache = self.inner.cache.read().await;
            let fresh = cache
                .fetched_at
                .is_some_and(|when| when.elapsed() < JWKS_TTL);
            if fresh && let Some(key) = cache.keys.iter().find(|key| key.kid == kid) {
                return Ok(key.clone());
            }
            if self.inner.certs_url.is_none() {
                return cache
                    .keys
                    .iter()
                    .find(|key| key.kid == kid)
                    .cloned()
                    .ok_or(JwtError::UnknownKey);
            }
        }

        let Some(certs_url) = self.inner.certs_url.as_deref() else {
            return Err(JwtError::UnknownKey);
        };
        let Some(client) = self.inner.client.as_ref() else {
            return Err(JwtError::JwksUnavailable);
        };

        let mut cache = self.inner.cache.write().await;
        // Re-check after acquiring the write lock in case another task just refreshed.
        let fresh = cache
            .fetched_at
            .is_some_and(|when| when.elapsed() < JWKS_TTL);
        if fresh && let Some(key) = cache.keys.iter().find(|key| key.kid == kid) {
            return Ok(key.clone());
        }
        let in_cooldown = cache
            .last_attempt
            .is_some_and(|when| when.elapsed() < JWKS_REFRESH_COOLDOWN);
        if in_cooldown && !cache.keys.is_empty() {
            return cache
                .keys
                .iter()
                .find(|key| key.kid == kid)
                .cloned()
                .ok_or(JwtError::UnknownKey);
        }

        cache.last_attempt = Some(Instant::now());
        match fetch_jwks(client, certs_url).await {
            Ok(keys) => {
                cache.keys = keys;
                cache.fetched_at = Some(Instant::now());
                cache
                    .keys
                    .iter()
                    .find(|key| key.kid == kid)
                    .cloned()
                    .ok_or(JwtError::UnknownKey)
            }
            Err(err) => {
                eprintln!("cf_jwt: failed to fetch JWKS: {err}");
                // Fall back to a still-usable cached key if available during a brief outage.
                if let Some(key) = cache.keys.iter().find(|key| key.kid == kid) {
                    Ok(key.clone())
                } else {
                    Err(JwtError::JwksUnavailable)
                }
            }
        }
    }
}

async fn fetch_jwks(client: &reqwest::Client, url: &str) -> Result<Vec<RsaJwk>, &'static str> {
    let mut response = client
        .get(url)
        .timeout(READ_TIMEOUT)
        .send()
        .await
        .map_err(|_| "request_failed")?;
    if !response.status().is_success() {
        return Err("bad_status");
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "read_failed")? {
        if body.len().saturating_add(chunk.len()) > MAX_JWKS_BYTES {
            return Err("response_too_large");
        }
        body.extend_from_slice(&chunk);
    }
    let document: JwksDocument = serde_json::from_slice(&body).map_err(|_| "invalid_json")?;
    let mut keys = Vec::new();
    for entry in document.keys {
        if entry.kty.as_deref() != Some("RSA") {
            continue;
        }
        if let Some(alg) = entry.alg.as_deref()
            && alg != "RS256"
        {
            continue;
        }
        let (Some(kid), Some(n_b64), Some(e_b64)) = (entry.kid, entry.n, entry.e) else {
            continue;
        };
        let kid = kid.trim().to_owned();
        if kid.is_empty() {
            continue;
        }
        let (Ok(n), Ok(e)) = (URL_SAFE_NO_PAD.decode(n_b64), URL_SAFE_NO_PAD.decode(e_b64)) else {
            continue;
        };
        if !n.is_empty() && !e.is_empty() {
            keys.push(RsaJwk { kid, n, e });
        }
    }
    if keys.is_empty() {
        return Err("no_rsa_keys");
    }
    Ok(keys)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::{
        rand::SystemRandom,
        signature::{RSA_PKCS1_SHA256, RsaKeyPair},
    };
    use serde_json::json;

    // Synthetically generated throwaway RSA-2048 PKCS#8 private key for unit tests only.
    // Never used outside tests.
    fn test_key_pair() -> RsaKeyPair {
        RsaKeyPair::from_pkcs8(TEST_RSA_PKCS8).expect("valid test PKCS#8 key")
    }

    fn test_jwk(kid: &str) -> RsaJwk {
        let pair = test_key_pair();
        RsaJwk::from_pkcs1_der(kid, pair.public().as_ref()).expect("valid PKCS#1 DER")
    }

    fn sign_jwt(
        pair: &RsaKeyPair,
        header: serde_json::Value,
        payload: serde_json::Value,
    ) -> String {
        let header_b64 = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&header).unwrap());
        let payload_b64 = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&payload).unwrap());
        let signing_input = format!("{header_b64}.{payload_b64}");
        let rng = SystemRandom::new();
        let mut sig = vec![0u8; pair.public().modulus_len()];
        pair.sign(&RSA_PKCS1_SHA256, &rng, signing_input.as_bytes(), &mut sig)
            .unwrap();
        let sig_b64 = URL_SAFE_NO_PAD.encode(&sig);
        format!("{signing_input}.{sig_b64}")
    }

    // Replaced in next check if openssl generation differs; placeholder verified below.
    const TEST_RSA_PKCS8: &[u8] = include_bytes!("../tests/common/test_rsa_2048.pk8");
    const ISSUER: &str = "https://family.cloudflareaccess.com";
    const AUD: &str = "test-audience-tag";
    const NOW: u64 = 1_766_000_000;

    #[test]
    fn config_validates_team_and_aud() {
        let cfg = CfAccessConfig::new(" My-Family ", " aud-123 ").unwrap();
        assert_eq!(cfg.team, "my-family");
        assert_eq!(cfg.aud, "aud-123");
        assert_eq!(cfg.issuer(), "https://my-family.cloudflareaccess.com");
        assert_eq!(
            cfg.certs_url(),
            "https://my-family.cloudflareaccess.com/cdn-cgi/access/certs"
        );
        for bad in ["", "-bad", "bad-", "a.b", "a/b", "evil.example:80", "a b"] {
            assert_eq!(
                CfAccessConfig::new(bad, "aud").unwrap_err(),
                "DRAWTRAIL_CF_ACCESS_TEAM",
                "{bad:?}"
            );
        }
        assert_eq!(
            CfAccessConfig::new("family", "   ").unwrap_err(),
            "DRAWTRAIL_CF_ACCESS_AUD"
        );
    }

    #[tokio::test]
    async fn verifies_email_and_service_token_jwts_and_rejects_bad_ones() {
        let pair = test_key_pair();
        let verifier = CfAccessVerifier::with_static_keys(
            ISSUER.to_owned(),
            AUD.to_owned(),
            vec![test_jwk("k1")],
        );

        // Valid email JWT (single audience string).
        let email_jwt = sign_jwt(
            &pair,
            json!({ "alg": "RS256", "kid": "k1" }),
            json!({
                "iss": ISSUER,
                "aud": AUD,
                "exp": NOW + 300,
                "nbf": NOW - 10,
                "email": " Parent@Example.COM "
            }),
        );
        let claims = verifier.verify_at(&email_jwt, NOW).await.unwrap();
        assert_eq!(claims.email.as_deref(), Some("parent@example.com"));
        assert_eq!(claims.common_name, None);

        // Valid service token JWT (array audience).
        let svc_jwt = sign_jwt(
            &pair,
            json!({ "alg": "RS256", "kid": "k1" }),
            json!({
                "iss": format!("{ISSUER}/"),
                "aud": ["other", AUD],
                "exp": NOW + 300,
                "common_name": "replica-token-1.access"
            }),
        );
        let claims = verifier.verify_at(&svc_jwt, NOW).await.unwrap();
        assert_eq!(claims.email, None);
        assert_eq!(
            claims.common_name.as_deref(),
            Some("replica-token-1.access")
        );

        // Tampered payload fails signature check.
        let parts: Vec<&str> = email_jwt.split('.').collect();
        let evil_payload = URL_SAFE_NO_PAD.encode(
            serde_json::to_vec(&json!({
                "iss": ISSUER,
                "aud": AUD,
                "exp": NOW + 300,
                "email": "admin@example.com"
            }))
            .unwrap(),
        );
        let tampered = format!("{}.{evil_payload}.{}", parts[0], parts[2]);
        assert_eq!(
            verifier.verify_at(&tampered, NOW).await,
            Err(JwtError::InvalidSignature)
        );

        // Wrong signature bytes.
        let mut bad_sig_bytes = URL_SAFE_NO_PAD.decode(parts[2]).unwrap();
        bad_sig_bytes[0] ^= 0x01;
        let bad_sig = format!(
            "{}.{}.{}",
            parts[0],
            parts[1],
            URL_SAFE_NO_PAD.encode(bad_sig_bytes)
        );
        assert_eq!(
            verifier.verify_at(&bad_sig, NOW).await,
            Err(JwtError::InvalidSignature)
        );

        // Expired `exp` (past clock skew).
        let expired = sign_jwt(
            &pair,
            json!({ "alg": "RS256", "kid": "k1" }),
            json!({ "iss": ISSUER, "aud": AUD, "exp": NOW - 61, "email": "a@example.com" }),
        );
        assert_eq!(
            verifier.verify_at(&expired, NOW).await,
            Err(JwtError::Expired)
        );

        // Future `nbf` (beyond clock skew).
        let future = sign_jwt(
            &pair,
            json!({ "alg": "RS256", "kid": "k1" }),
            json!({ "iss": ISSUER, "aud": AUD, "exp": NOW + 600, "nbf": NOW + 61 }),
        );
        assert_eq!(
            verifier.verify_at(&future, NOW).await,
            Err(JwtError::NotYetValid)
        );

        // Wrong audience.
        let wrong_aud = sign_jwt(
            &pair,
            json!({ "alg": "RS256", "kid": "k1" }),
            json!({ "iss": ISSUER, "aud": "other-aud", "exp": NOW + 300 }),
        );
        assert_eq!(
            verifier.verify_at(&wrong_aud, NOW).await,
            Err(JwtError::InvalidClaims)
        );

        // Wrong issuer.
        let wrong_iss = sign_jwt(
            &pair,
            json!({ "alg": "RS256", "kid": "k1" }),
            json!({ "iss": "https://other.cloudflareaccess.com", "aud": AUD, "exp": NOW + 300 }),
        );
        assert_eq!(
            verifier.verify_at(&wrong_iss, NOW).await,
            Err(JwtError::InvalidClaims)
        );

        // Wrong algorithm.
        let wrong_alg = sign_jwt(
            &pair,
            json!({ "alg": "none", "kid": "k1" }),
            json!({ "iss": ISSUER, "aud": AUD, "exp": NOW + 300 }),
        );
        assert_eq!(
            verifier.verify_at(&wrong_alg, NOW).await,
            Err(JwtError::UnsupportedAlgorithm)
        );

        // Unknown kid.
        let wrong_kid = sign_jwt(
            &pair,
            json!({ "alg": "RS256", "kid": "unknown" }),
            json!({ "iss": ISSUER, "aud": AUD, "exp": NOW + 300 }),
        );
        assert_eq!(
            verifier.verify_at(&wrong_kid, NOW).await,
            Err(JwtError::UnknownKey)
        );

        // Malformed.
        assert_eq!(
            verifier.verify_at("not-a-jwt", NOW).await,
            Err(JwtError::Malformed)
        );
    }

    #[tokio::test]
    async fn fetches_jwks_from_certs_url() {
        let pair = test_key_pair();
        let jwk = test_jwk("kid-live");
        let body = json!({
            "keys": [
                {
                    "kty": "RSA",
                    "kid": jwk.kid,
                    "alg": "RS256",
                    "n": URL_SAFE_NO_PAD.encode(&jwk.n),
                    "e": URL_SAFE_NO_PAD.encode(&jwk.e),
                }
            ]
        })
        .to_string();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let certs_url = format!(
            "http://{}/cdn-cgi/access/certs",
            listener.local_addr().unwrap()
        );
        let server = tokio::spawn(async move {
            let app = axum::Router::new().route(
                "/cdn-cgi/access/certs",
                axum::routing::get(move || async move { body.clone() }),
            );
            axum::serve(listener, app).await.unwrap();
        });

        let verifier =
            CfAccessVerifier::with_certs_url(ISSUER.to_owned(), AUD.to_owned(), certs_url).unwrap();
        let jwt = sign_jwt(
            &pair,
            json!({ "alg": "RS256", "kid": "kid-live" }),
            json!({ "iss": ISSUER, "aud": AUD, "exp": NOW + 300, "email": "live@example.com" }),
        );
        let claims = verifier.verify_at(&jwt, NOW).await.unwrap();
        assert_eq!(claims.email.as_deref(), Some("live@example.com"));
        server.abort();
    }
}
