//! Per-email and scoped service-token access control behind Cloudflare Access (ADR 0015).
//!
//! When `DRAWTRAIL_WRITER_EMAILS`, `DRAWTRAIL_WRITER_SERVICE_TOKENS`, or
//! `DRAWTRAIL_UPLOAD_SERVICE_TOKENS` is set, a primary server classifies every caller as:
//! - [`CallerKind::Writer`]: allowlisted email, allowlisted writer service token, or direct
//!   loopback request without Cloudflare proxy/identity headers.
//! - [`CallerKind::Uploader`]: allowlisted upload service token (`DRAWTRAIL_UPLOAD_SERVICE_TOKENS`,
//!   e.g. an iPhone Shortcut). May call `GET /api/health`, `GET /api/library`, `POST /api/artworks`,
//!   and `POST /api/artworks/{id}/pages` only.
//! - [`CallerKind::Replica`]: allowlisted replica service token
//!   (`DRAWTRAIL_REPLICA_SERVICE_TOKENS`, e.g. the Mac mini replica). May read `/api/health`,
//!   `/api/library`, `/api/sync/revision`, `/api/sync/snapshot`, `/api/sync/originals`, and
//!   `/api/media/{sha256}/original` only.
//! - [`CallerKind::ReadOnly`]: everyone else. May read live non-raw endpoints only; mutations,
//!   `/api/export`, `/api/trash`, `/api/sync/*`, trashed items, and raw image/`native_source`
//!   originals are refused.
//!
//! When `DRAWTRAIL_CF_ACCESS_TEAM` and `DRAWTRAIL_CF_ACCESS_AUD` are set, non-loopback requests
//! must carry a valid RS256 `Cf-Access-Jwt-Assertion`; its verified claims replace raw identity
//! headers, failing closed with `401 auth_required` on missing or invalid assertions.

use std::{
    net::{Ipv4Addr, SocketAddr},
    sync::Arc,
};

use axum::{
    extract::{ConnectInfo, Request, State},
    http::{HeaderMap, Method, StatusCode, header::HOST},
    middleware::Next,
    response::{IntoResponse, Response},
};

use crate::{api::forbidden, cf_jwt::VerifiedClaims, error::ApiError, state::AppState};

pub const CF_EMAIL_HEADER: &str = "cf-access-authenticated-user-email";
pub const CF_CLIENT_ID_HEADER: &str = "cf-access-client-id";
pub const CF_JWT_HEADER: &str = "cf-access-jwt-assertion";

/// Effective permission level for a single request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CallerKind {
    Writer,
    Uploader,
    Replica,
    ReadOnly,
}

impl CallerKind {
    pub const fn can_write(self) -> bool {
        matches!(self, Self::Writer)
    }

    pub const fn can_see_trashed(self) -> bool {
        matches!(self, Self::Writer | Self::Replica)
    }

    pub const fn can_read_raw_originals(self) -> bool {
        matches!(self, Self::Writer | Self::Replica)
    }
}

/// Authenticated identity extracted from either a verified JWT or raw headers.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Identity {
    Email(String),
    ServiceToken(String),
    None,
}

/// Who may access a primary library (ADR 0015).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum WriteAccess {
    /// Unset: anyone who can reach a primary server has full access (development default).
    #[default]
    Open,
    /// Restricted by email and scoped service-token allowlists.
    Restricted {
        emails: Arc<[String]>,
        writer_tokens: Arc<[String]>,
        upload_tokens: Arc<[String]>,
        replica_tokens: Arc<[String]>,
    },
}

fn parse_lower_list(raw: &str) -> Arc<[String]> {
    raw.split(',')
        .map(|entry| entry.trim().to_ascii_lowercase())
        .filter(|entry| !entry.is_empty())
        .collect()
}

fn parse_list(raw: &str) -> Arc<[String]> {
    raw.split(',')
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
        .map(str::to_owned)
        .collect()
}

impl WriteAccess {
    /// Parses `DRAWTRAIL_WRITER_EMAILS` and `DRAWTRAIL_WRITER_SERVICE_TOKENS`.
    pub fn from_lists(emails: &str, service_tokens: &str) -> Self {
        Self::from_all_lists(emails, service_tokens, "", "")
    }

    /// Parses all email and service-token allowlists. Remains [`Self::Open`] when `emails`,
    /// `writer_tokens`, and `upload_tokens` are all empty (so configuring only `replica_tokens`
    /// does not unexpectedly lock out interactive writers).
    pub fn from_all_lists(
        emails: &str,
        writer_tokens: &str,
        upload_tokens: &str,
        replica_tokens: &str,
    ) -> Self {
        let emails = parse_lower_list(emails);
        let writer_tokens = parse_list(writer_tokens);
        let upload_tokens = parse_list(upload_tokens);
        let replica_tokens = parse_list(replica_tokens);
        if emails.is_empty() && writer_tokens.is_empty() && upload_tokens.is_empty() {
            Self::Open
        } else {
            Self::Restricted {
                emails,
                writer_tokens,
                upload_tokens,
                replica_tokens,
            }
        }
    }

    /// Convenience check for header-only callers (no peer address or JWT verifier).
    pub fn can_write(&self, headers: &HeaderMap) -> bool {
        self.classify_headers(headers, true).can_write()
    }

    fn classify_headers(&self, headers: &HeaderMap, peer_is_loopback: bool) -> CallerKind {
        let Self::Restricted { .. } = self else {
            return CallerKind::Writer;
        };
        let identity = header_identity(headers);
        let loopback = direct_loopback(headers, peer_is_loopback);
        self.classify_identity(identity, loopback)
    }

    fn classify_identity(&self, identity: Identity, is_direct_loopback: bool) -> CallerKind {
        let Self::Restricted {
            emails,
            writer_tokens,
            upload_tokens,
            replica_tokens,
        } = self
        else {
            return CallerKind::Writer;
        };
        match identity {
            Identity::Email(email) => {
                if emails.iter().any(|allowed| allowed == &email) {
                    CallerKind::Writer
                } else {
                    CallerKind::ReadOnly
                }
            }
            Identity::ServiceToken(client_id) => {
                if writer_tokens.iter().any(|allowed| allowed == &client_id) {
                    CallerKind::Writer
                } else if upload_tokens.iter().any(|allowed| allowed == &client_id) {
                    CallerKind::Uploader
                } else if replica_tokens.iter().any(|allowed| allowed == &client_id) {
                    CallerKind::Replica
                } else {
                    CallerKind::ReadOnly
                }
            }
            Identity::None => {
                if is_direct_loopback {
                    CallerKind::Writer
                } else {
                    CallerKind::ReadOnly
                }
            }
        }
    }
}

/// Extracts at most one non-empty header value; multiple occurrences return `Err(())`.
fn single_header<'a>(headers: &'a HeaderMap, name: &str) -> Result<Option<&'a str>, ()> {
    let mut values = headers.get_all(name).iter();
    let Some(first) = values.next() else {
        return Ok(None);
    };
    if values.next().is_some() {
        return Err(());
    }
    first.to_str().map(Some).map_err(|_| ())
}

/// Identity from raw headers when no JWT verifier is configured.
///
/// Precedence prevents a read-only email visitor from injecting a forged `Cf-Access-Client-Id`:
/// if `Cf-Access-Authenticated-User-Email` is present (even empty), it takes precedence and never
/// falls through to `Cf-Access-Client-Id` or loopback. Duplicate headers degrade to `ReadOnly`
/// via an empty email sentinel.
fn header_identity(headers: &HeaderMap) -> Identity {
    match single_header(headers, CF_EMAIL_HEADER) {
        Err(()) => return Identity::Email(String::new()),
        Ok(Some(value)) => return Identity::Email(value.trim().to_ascii_lowercase()),
        Ok(None) => {}
    }
    match single_header(headers, CF_CLIENT_ID_HEADER) {
        Err(()) => Identity::ServiceToken(String::new()),
        Ok(Some(value)) => Identity::ServiceToken(value.trim().to_owned()),
        Ok(None) => Identity::None,
    }
}

fn claims_identity(claims: VerifiedClaims) -> Identity {
    if let Some(email) = claims.email {
        Identity::Email(email)
    } else if let Some(common_name) = claims.common_name {
        Identity::ServiceToken(common_name)
    } else {
        Identity::None
    }
}

fn has_cloudflare_headers(headers: &HeaderMap) -> bool {
    headers.contains_key("cf-ray")
        || headers.contains_key("cf-connecting-ip")
        || headers.contains_key(CF_JWT_HEADER)
}

fn direct_loopback(headers: &HeaderMap, peer_is_loopback: bool) -> bool {
    peer_is_loopback
        && !has_cloudflare_headers(headers)
        && !headers.contains_key(CF_EMAIL_HEADER)
        && !headers.contains_key(CF_CLIENT_ID_HEADER)
        && is_loopback_request(headers)
}

fn peer_is_loopback(request: &Request, require_peer_info: bool) -> bool {
    match request.extensions().get::<ConnectInfo<SocketAddr>>() {
        Some(ConnectInfo(addr)) => addr.ip().is_loopback(),
        None => !require_peer_info,
    }
}

fn is_loopback_request(headers: &HeaderMap) -> bool {
    let Some(host) = headers.get(HOST).and_then(|value| value.to_str().ok()) else {
        return false;
    };
    if !is_loopback_authority(host) {
        return false;
    }
    headers.get_all("x-forwarded-host").iter().all(|value| {
        value.to_str().is_ok_and(|list| {
            list.split(',')
                .all(|entry| is_loopback_authority(entry.trim()))
        })
    })
}

fn is_loopback_authority(authority: &str) -> bool {
    let authority = authority.trim().to_ascii_lowercase();
    let name = if authority.starts_with('[') {
        let Some(end) = authority.find(']') else {
            return false;
        };
        let rest = &authority[end + 1..];
        if !(rest.is_empty() || is_port(rest)) {
            return false;
        }
        &authority[..=end]
    } else {
        match authority.rsplit_once(':') {
            Some((name, port)) if is_port(&format!(":{port}")) => name,
            Some(_) => return false,
            None => authority.as_str(),
        }
    };
    let name = name.trim_end_matches('.');
    name == "localhost"
        || name == "[::1]"
        || name.parse::<Ipv4Addr>().is_ok_and(|ip| ip.is_loopback())
}

fn is_port(text: &str) -> bool {
    text.strip_prefix(':')
        .is_some_and(|port| !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()))
}

fn auth_required() -> ApiError {
    ApiError::new(StatusCode::UNAUTHORIZED, "auth_required")
}

/// Verifies `Cf-Access-Jwt-Assertion` on non-loopback requests when `cf_access` is configured.
/// Returns `Ok(Some(claims))` on verified proxied request, `Ok(None)` for direct loopback or
/// when JWT verification is disabled, or `Err(401)` on missing/invalid assertion.
async fn verify_jwt_if_configured(
    state: &AppState,
    headers: &HeaderMap,
    is_loopback: bool,
) -> Result<Option<VerifiedClaims>, ApiError> {
    let Some(verifier) = state.cf_access.as_ref() else {
        return Ok(None);
    };
    if is_loopback {
        return Ok(None);
    }
    let Ok(Some(token)) = single_header(headers, CF_JWT_HEADER) else {
        return Err(auth_required());
    };
    let token = token.trim().to_owned();
    if token.is_empty() {
        return Err(auth_required());
    }
    match verifier.verify(&token).await {
        Ok(claims) => Ok(Some(claims)),
        Err(_) => Err(auth_required()),
    }
}

/// Middleware for the static web app: enforces Cloudflare Access JWT on non-loopback requests
/// when `DRAWTRAIL_CF_ACCESS_TEAM` and `DRAWTRAIL_CF_ACCESS_AUD` are configured.
pub async fn require_cf_access_jwt(
    State(state): State<AppState>,
    request: Request,
    next: Next,
) -> Response {
    let is_loopback = direct_loopback(
        request.headers(),
        peer_is_loopback(&request, state.require_peer_info),
    );
    if let Err(err) = verify_jwt_if_configured(&state, request.headers(), is_loopback).await {
        return err.into_response();
    }
    next.run(request).await
}

fn is_single_segment(text: &str) -> bool {
    !text.is_empty() && !text.contains('/')
}

fn uploader_allowed(method: &Method, path: &str) -> bool {
    if *method == Method::GET {
        return path == "/health" || path == "/library";
    }
    if *method != Method::POST {
        return false;
    }
    if path == "/artworks" {
        return true;
    }
    path.strip_prefix("/artworks/")
        .and_then(|rest| rest.strip_suffix("/pages"))
        .is_some_and(is_single_segment)
}

fn replica_allowed(method: &Method, path: &str) -> bool {
    if !matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS) {
        return false;
    }
    if matches!(
        path,
        "/health" | "/library" | "/sync/revision" | "/sync/snapshot" | "/sync/originals"
    ) {
        return true;
    }
    path.strip_prefix("/media/")
        .and_then(|rest| rest.strip_suffix("/original"))
        .is_some_and(is_single_segment)
}

/// Classifies the caller (verifying the Cloudflare Access JWT when configured), attaches
/// [`CallerKind`] to request extensions, and enforces per-role route access on a primary server.
pub async fn enforce_write_access(
    State(state): State<AppState>,
    mut request: Request,
    next: Next,
) -> Response {
    let is_loopback = direct_loopback(
        request.headers(),
        peer_is_loopback(&request, state.require_peer_info),
    );
    let verified_claims =
        match verify_jwt_if_configured(&state, request.headers(), is_loopback).await {
            Ok(claims) => claims,
            Err(err) => return err.into_response(),
        };

    if state.replica.is_some() {
        request.extensions_mut().insert(CallerKind::Writer);
        return next.run(request).await;
    }

    let identity = match verified_claims {
        Some(claims) => claims_identity(claims),
        None => header_identity(request.headers()),
    };
    let caller = state.write_access.classify_identity(identity, is_loopback);
    request.extensions_mut().insert(caller);

    let path = request.uri().path();
    let path = path.strip_prefix("/api").unwrap_or(path);
    match caller {
        CallerKind::Writer => next.run(request).await,
        CallerKind::Uploader => {
            if uploader_allowed(request.method(), path) {
                next.run(request).await
            } else {
                forbidden("read_only_access").into_response()
            }
        }
        CallerKind::Replica => {
            if replica_allowed(request.method(), path) {
                next.run(request).await
            } else {
                forbidden("read_only_access").into_response()
            }
        }
        CallerKind::ReadOnly => {
            let reads = matches!(
                *request.method(),
                Method::GET | Method::HEAD | Method::OPTIONS
            );
            if !reads {
                return forbidden("read_only_access").into_response();
            }
            if path == "/export"
                || path.starts_with("/export/")
                || path == "/trash"
                || path.starts_with("/trash/")
                || path == "/sync"
                || path.starts_with("/sync/")
                || path == "/google-photos"
                || path.starts_with("/google-photos/")
            {
                return forbidden("read_only_access").into_response();
            }
            next.run(request).await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(pairs: &[(&'static str, &'static str)]) -> HeaderMap {
        let mut map = HeaderMap::new();
        for (name, value) in pairs {
            map.append(*name, value.parse().unwrap());
        }
        map
    }

    #[test]
    fn empty_writer_and_upload_lists_stay_open() {
        let access = WriteAccess::from_all_lists(" , ", "", "", "replica-1");
        assert_eq!(access, WriteAccess::Open);
        assert_eq!(
            access.classify_headers(&headers(&[("host", "drawtrail.example.dev")]), false),
            CallerKind::Writer
        );
    }

    #[test]
    fn restricted_checks_email_case_insensitively_and_precedence() {
        let access = WriteAccess::from_all_lists(
            " Parent@Example.com , artist@example.com ",
            "writer-1",
            "upload-1",
            "replica-1",
        );
        assert_eq!(
            access.classify_headers(
                &headers(&[
                    ("host", "drawtrail.example.dev"),
                    (CF_EMAIL_HEADER, "parent@example.com")
                ]),
                false
            ),
            CallerKind::Writer
        );
        assert_eq!(
            access.classify_headers(
                &headers(&[
                    ("host", "drawtrail.example.dev"),
                    (CF_EMAIL_HEADER, " Artist@Example.COM ")
                ]),
                false
            ),
            CallerKind::Writer
        );
        // Read-only email with a forged replica service token ID stays ReadOnly.
        assert_eq!(
            access.classify_headers(
                &headers(&[
                    ("host", "drawtrail.example.dev"),
                    (CF_EMAIL_HEADER, "guest@example.com"),
                    (CF_CLIENT_ID_HEADER, "replica-1")
                ]),
                false
            ),
            CallerKind::ReadOnly
        );
        // Empty email header never falls through to loopback or client ID.
        assert_eq!(
            access.classify_headers(
                &headers(&[
                    ("host", "127.0.0.1:4780"),
                    (CF_EMAIL_HEADER, ""),
                    (CF_CLIENT_ID_HEADER, "writer-1")
                ]),
                true
            ),
            CallerKind::ReadOnly
        );
        // Duplicate email headers degrade to ReadOnly even if one matches.
        assert_eq!(
            access.classify_headers(
                &headers(&[
                    ("host", "drawtrail.example.dev"),
                    (CF_EMAIL_HEADER, "parent@example.com"),
                    (CF_EMAIL_HEADER, "guest@example.com"),
                ]),
                false
            ),
            CallerKind::ReadOnly
        );
    }

    #[test]
    fn restricted_classifies_scoped_service_tokens() {
        let access =
            WriteAccess::from_all_lists("parent@example.com", "writer-1", "upload-1", "replica-1");
        assert_eq!(
            access.classify_headers(
                &headers(&[
                    ("host", "drawtrail.example.dev"),
                    (CF_CLIENT_ID_HEADER, "writer-1")
                ]),
                false
            ),
            CallerKind::Writer
        );
        assert_eq!(
            access.classify_headers(
                &headers(&[
                    ("host", "drawtrail.example.dev"),
                    (CF_CLIENT_ID_HEADER, "upload-1")
                ]),
                false
            ),
            CallerKind::Uploader
        );
        assert_eq!(
            access.classify_headers(
                &headers(&[
                    ("host", "drawtrail.example.dev"),
                    (CF_CLIENT_ID_HEADER, "replica-1")
                ]),
                false
            ),
            CallerKind::Replica
        );
        assert_eq!(
            access.classify_headers(
                &headers(&[
                    ("host", "drawtrail.example.dev"),
                    (CF_CLIENT_ID_HEADER, "unknown-token")
                ]),
                false
            ),
            CallerKind::ReadOnly
        );
        // Duplicate client ID headers degrade to ReadOnly.
        assert_eq!(
            access.classify_headers(
                &headers(&[
                    ("host", "drawtrail.example.dev"),
                    (CF_CLIENT_ID_HEADER, "replica-1"),
                    (CF_CLIENT_ID_HEADER, "evil"),
                ]),
                false
            ),
            CallerKind::ReadOnly
        );
    }

    #[test]
    fn direct_loopback_requires_loopback_peer_and_no_proxy_headers() {
        let access = WriteAccess::from_lists("parent@example.com", "");
        for host in [
            "127.0.0.1:4780",
            "127.0.0.1",
            "localhost:5173",
            "[::1]:4780",
        ] {
            assert_eq!(
                access.classify_headers(&headers(&[("host", host)]), true),
                CallerKind::Writer,
                "{host}"
            );
            // Non-loopback TCP peer with spoofed Host: 127.0.0.1 is denied.
            assert_eq!(
                access.classify_headers(&headers(&[("host", host)]), false),
                CallerKind::ReadOnly,
                "non-loopback peer {host}"
            );
        }
        for header in ["cf-ray", "cf-connecting-ip", CF_JWT_HEADER] {
            assert_eq!(
                access.classify_headers(
                    &headers(&[("host", "127.0.0.1:4780"), (header, "present")]),
                    true
                ),
                CallerKind::ReadOnly
            );
        }
        for host in [
            "192.168.1.20:4780",
            "drawtrail.example.dev",
            "macbook.local:4780",
        ] {
            assert_eq!(
                access.classify_headers(&headers(&[("host", host)]), true),
                CallerKind::ReadOnly,
                "{host}"
            );
        }
        assert_eq!(
            access.classify_headers(
                &headers(&[
                    ("host", "127.0.0.1:4780"),
                    ("x-forwarded-host", "drawtrail.example.dev")
                ]),
                true
            ),
            CallerKind::ReadOnly
        );
        assert_eq!(
            access.classify_headers(&headers(&[]), true),
            CallerKind::ReadOnly
        );
    }

    #[test]
    fn route_allowlists_match_expected_paths() {
        assert!(uploader_allowed(&Method::GET, "/health"));
        assert!(uploader_allowed(&Method::GET, "/library"));
        assert!(uploader_allowed(&Method::POST, "/artworks"));
        assert!(uploader_allowed(&Method::POST, "/artworks/abc-123/pages"));
        assert!(!uploader_allowed(&Method::POST, "/artworks/a/b/pages"));
        assert!(!uploader_allowed(&Method::GET, "/artworks"));
        assert!(!uploader_allowed(&Method::POST, "/profiles"));
        assert!(!uploader_allowed(&Method::DELETE, "/artworks/abc"));
        assert!(!uploader_allowed(&Method::GET, "/export"));
        assert!(!uploader_allowed(&Method::GET, "/sync/snapshot"));

        assert!(replica_allowed(&Method::GET, "/health"));
        assert!(replica_allowed(&Method::GET, "/library"));
        assert!(replica_allowed(&Method::GET, "/sync/revision"));
        assert!(replica_allowed(&Method::GET, "/sync/snapshot"));
        assert!(replica_allowed(&Method::GET, "/sync/originals"));
        assert!(replica_allowed(&Method::GET, "/media/abc/original"));
        assert!(!replica_allowed(&Method::GET, "/media/abc/thumb"));
        assert!(!replica_allowed(&Method::GET, "/media/a/b/original"));
        assert!(!replica_allowed(&Method::POST, "/sync/pull"));
        assert!(!replica_allowed(&Method::GET, "/export"));
        assert!(!replica_allowed(&Method::GET, "/trash"));
    }
}
