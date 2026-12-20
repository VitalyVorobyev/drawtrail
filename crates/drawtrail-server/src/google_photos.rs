//! Opt-in Google Photos Picker API client (ADR 0016).
//!
//! Uses only the minimal `photospicker.mediaitems.readonly` scope. OAuth access and refresh
//! tokens live strictly in memory (never written to SQLite, exports, logs, or replicas).
//! All selected photo bytes stream through `MediaStore::begin()` and `import::create_artwork`
//! with `OnDuplicate::Skip`, matching the normal upload path.

use std::{
    collections::HashMap,
    io,
    sync::Arc,
    time::{Duration, Instant},
};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::Mutex;
use utoipa::ToSchema;

use crate::{
    api::MAX_UPLOAD_BYTES,
    config::GooglePhotosConfig,
    import::{self, Imported, NewArtwork, OnDuplicate, Origin, Upload},
    media::sniff_image_mime,
    state::AppState,
};

pub const PICKER_SCOPE: &str = "https://www.googleapis.com/auth/photospicker.mediaitems.readonly";
const DEFAULT_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const DEFAULT_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const DEFAULT_PICKER_BASE_URL: &str = "https://photospicker.googleapis.com";

const API_TIMEOUT: Duration = Duration::from_secs(30);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(120);
const FLOW_TTL: Duration = Duration::from_secs(600);
const SESSION_TTL: Duration = Duration::from_secs(7200);
const MAX_PENDING_FLOWS: usize = 32;
const TOKEN_REFRESH_SKEW: Duration = Duration::from_secs(60);
const MAX_FILENAME_CHARS: usize = 255;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PickerState {
    Waiting,
    Importing,
    Done,
    Error,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PickerSessionStatus {
    pub session_id: String,
    pub state: PickerState,
    pub total: u32,
    pub added: u32,
    pub existed: u32,
    pub skipped: u32,
    pub failed: u32,
    #[schema(required = true)]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PickerSessionCreated {
    pub session_id: String,
    pub picker_uri: String,
    pub poll_interval_ms: u64,
}

#[derive(Debug)]
struct PendingAuth {
    code_verifier: String,
    redirect_uri: String,
    expires_at: Instant,
}

#[derive(Debug, Clone)]
struct OAuthTokens {
    access_token: String,
    refresh_token: Option<String>,
    expires_at: Instant,
}

#[derive(Debug, Clone)]
struct SessionEntry {
    artist_id: String,
    acting_profile: String,
    status: PickerSessionStatus,
    import_started: bool,
    created_at: Instant,
}

#[derive(Debug, Default)]
struct InnerState {
    pending_flows: HashMap<String, PendingAuth>,
    tokens: Option<OAuthTokens>,
    sessions: HashMap<String, SessionEntry>,
}

#[derive(Debug)]
pub struct GooglePhotosService {
    config: GooglePhotosConfig,
    auth_url: String,
    token_url: String,
    picker_base_url: String,
    allow_any_download_host: bool,
    api_client: reqwest::Client,
    media_client: reqwest::Client,
    inner: Mutex<InnerState>,
}

#[derive(Debug)]
pub enum GooglePhotosError {
    NotConnected,
    InvalidState,
    SessionNotFound,
    Upstream(&'static str),
}

impl GooglePhotosError {
    pub const fn code(&self) -> &'static str {
        match self {
            Self::NotConnected => "google_photos_not_connected",
            Self::InvalidState => "invalid_request",
            Self::SessionNotFound => "not_found",
            Self::Upstream(code) => code,
        }
    }
}

impl GooglePhotosService {
    pub fn new(config: GooglePhotosConfig) -> Result<Self, io::Error> {
        Self::with_endpoints(
            config,
            DEFAULT_AUTH_URL.to_owned(),
            DEFAULT_TOKEN_URL.to_owned(),
            DEFAULT_PICKER_BASE_URL.to_owned(),
            false,
        )
    }

    /// Builds a service pointed at custom endpoints (used by integration tests with a mock server).
    pub fn with_mock_endpoints(
        config: GooglePhotosConfig,
        auth_url: String,
        token_url: String,
        picker_base_url: String,
    ) -> Result<Self, io::Error> {
        Self::with_endpoints(config, auth_url, token_url, picker_base_url, true)
    }

    fn with_endpoints(
        config: GooglePhotosConfig,
        auth_url: String,
        token_url: String,
        picker_base_url: String,
        allow_any_download_host: bool,
    ) -> Result<Self, io::Error> {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let api_client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(API_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(io::Error::other)?;
        let media_client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(DOWNLOAD_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(io::Error::other)?;
        Ok(Self {
            config,
            auth_url,
            token_url,
            picker_base_url: picker_base_url.trim_end_matches('/').to_owned(),
            allow_any_download_host,
            api_client,
            media_client,
            inner: Mutex::new(InnerState::default()),
        })
    }

    pub fn redirect_uri_override(&self) -> Option<&str> {
        self.config.redirect_uri.as_deref()
    }

    pub async fn is_connected(&self) -> bool {
        self.inner.lock().await.tokens.is_some()
    }

    pub async fn disconnect(&self) {
        let mut inner = self.inner.lock().await;
        inner.tokens = None;
        inner.pending_flows.clear();
        inner.sessions.clear();
    }

    /// Creates a PKCE S256 OAuth authorization URL and remembers its state in memory.
    pub async fn start_auth(&self, redirect_uri: String) -> String {
        let state = random_b64url(24);
        let (verifier, challenge) = pkce_pair();
        let now = Instant::now();
        {
            let mut inner = self.inner.lock().await;
            inner.pending_flows.retain(|_, flow| flow.expires_at > now);
            if inner.pending_flows.len() >= MAX_PENDING_FLOWS {
                inner.pending_flows.clear();
            }
            inner.pending_flows.insert(
                state.clone(),
                PendingAuth {
                    code_verifier: verifier,
                    redirect_uri: redirect_uri.clone(),
                    expires_at: now + FLOW_TTL,
                },
            );
        }
        format!(
            "{}?response_type=code&client_id={}&redirect_uri={}&scope={}&state={}&code_challenge={}&code_challenge_method=S256&access_type=offline&prompt=consent",
            self.auth_url,
            url_encode(&self.config.client_id),
            url_encode(&redirect_uri),
            url_encode(PICKER_SCOPE),
            url_encode(&state),
            url_encode(&challenge),
        )
    }

    /// Completes the OAuth callback by exchanging the single-use authorization code for tokens.
    pub async fn complete_auth(&self, state: &str, code: &str) -> Result<(), GooglePhotosError> {
        let flow = {
            let mut inner = self.inner.lock().await;
            inner
                .pending_flows
                .retain(|_, entry| entry.expires_at > Instant::now());
            inner
                .pending_flows
                .remove(state)
                .ok_or(GooglePhotosError::InvalidState)?
        };
        if flow.expires_at <= Instant::now() || code.trim().is_empty() {
            return Err(GooglePhotosError::InvalidState);
        }
        let body = format!(
            "grant_type=authorization_code&code={}&client_id={}&client_secret={}&redirect_uri={}&code_verifier={}",
            url_encode(code),
            url_encode(&self.config.client_id),
            url_encode(&self.config.client_secret),
            url_encode(&flow.redirect_uri),
            url_encode(&flow.code_verifier),
        );
        let tokens = self.request_tokens(body, None).await?;
        self.inner.lock().await.tokens = Some(tokens);
        Ok(())
    }

    async fn request_tokens(
        &self,
        form_body: String,
        fallback_refresh: Option<String>,
    ) -> Result<OAuthTokens, GooglePhotosError> {
        let response = self
            .api_client
            .post(&self.token_url)
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body(form_body)
            .send()
            .await
            .map_err(|_| GooglePhotosError::Upstream("google_photos_unreachable"))?;
        if !response.status().is_success() {
            return Err(GooglePhotosError::Upstream("google_photos_auth_failed"));
        }
        let bytes = response
            .bytes()
            .await
            .map_err(|_| GooglePhotosError::Upstream("google_photos_auth_failed"))?;
        #[derive(Deserialize)]
        struct TokenResponse {
            access_token: String,
            refresh_token: Option<String>,
            expires_in: Option<u64>,
        }
        let parsed: TokenResponse = serde_json::from_slice(&bytes)
            .map_err(|_| GooglePhotosError::Upstream("google_photos_auth_failed"))?;
        let ttl = parsed.expires_in.unwrap_or(3600);
        Ok(OAuthTokens {
            access_token: parsed.access_token,
            refresh_token: parsed.refresh_token.or(fallback_refresh),
            expires_at: Instant::now() + Duration::from_secs(ttl),
        })
    }

    async fn valid_access_token(&self) -> Result<String, GooglePhotosError> {
        let current = self
            .inner
            .lock()
            .await
            .tokens
            .clone()
            .ok_or(GooglePhotosError::NotConnected)?;
        if current.expires_at > Instant::now() + TOKEN_REFRESH_SKEW {
            return Ok(current.access_token);
        }
        let Some(refresh_token) = current.refresh_token.clone() else {
            self.inner.lock().await.tokens = None;
            return Err(GooglePhotosError::NotConnected);
        };
        let body = format!(
            "grant_type=refresh_token&refresh_token={}&client_id={}&client_secret={}",
            url_encode(&refresh_token),
            url_encode(&self.config.client_id),
            url_encode(&self.config.client_secret),
        );
        match self.request_tokens(body, Some(refresh_token)).await {
            Ok(refreshed) => {
                let token = refreshed.access_token.clone();
                self.inner.lock().await.tokens = Some(refreshed);
                Ok(token)
            }
            Err(err) => {
                self.inner.lock().await.tokens = None;
                Err(err)
            }
        }
    }

    /// Creates a new Google Photos Picker session for the chosen artist.
    pub async fn create_session(
        &self,
        artist_id: String,
        acting_profile: String,
    ) -> Result<PickerSessionCreated, GooglePhotosError> {
        let access_token = self.valid_access_token().await?;
        let url = format!("{}/v1/sessions", self.picker_base_url);
        let response = self
            .api_client
            .post(&url)
            .bearer_auth(&access_token)
            .header("Content-Type", "application/json")
            .body("{}")
            .send()
            .await
            .map_err(|_| GooglePhotosError::Upstream("google_photos_unreachable"))?;
        if response.status() == reqwest::StatusCode::UNAUTHORIZED {
            self.inner.lock().await.tokens = None;
            return Err(GooglePhotosError::NotConnected);
        }
        if !response.status().is_success() {
            return Err(GooglePhotosError::Upstream("google_photos_picker_failed"));
        }
        let bytes = response
            .bytes()
            .await
            .map_err(|_| GooglePhotosError::Upstream("google_photos_picker_failed"))?;
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct PollingConfig {
            poll_interval: Option<String>,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct CreateResponse {
            id: String,
            picker_uri: String,
            polling_config: Option<PollingConfig>,
        }
        let created: CreateResponse = serde_json::from_slice(&bytes)
            .map_err(|_| GooglePhotosError::Upstream("google_photos_picker_failed"))?;
        let poll_interval_ms = created
            .polling_config
            .and_then(|cfg| cfg.poll_interval)
            .as_deref()
            .and_then(parse_google_duration_ms)
            .unwrap_or(3000)
            .clamp(2000, 10_000);

        let now = Instant::now();
        let mut inner = self.inner.lock().await;
        inner
            .sessions
            .retain(|_, entry| now.duration_since(entry.created_at) < SESSION_TTL);
        inner.sessions.insert(
            created.id.clone(),
            SessionEntry {
                artist_id,
                acting_profile,
                status: PickerSessionStatus {
                    session_id: created.id.clone(),
                    state: PickerState::Waiting,
                    total: 0,
                    added: 0,
                    existed: 0,
                    skipped: 0,
                    failed: 0,
                    error_code: None,
                },
                import_started: false,
                created_at: now,
            },
        );
        Ok(PickerSessionCreated {
            session_id: created.id,
            picker_uri: created.picker_uri,
            poll_interval_ms,
        })
    }

    /// Returns the status of a session; polls Google while waiting and starts the background
    /// import task once `mediaItemsSet` turns true.
    pub async fn session_status(
        self: &Arc<Self>,
        app_state: &AppState,
        session_id: &str,
    ) -> Result<PickerSessionStatus, GooglePhotosError> {
        let (needs_poll, artist_id, acting_profile, snapshot) = {
            let inner = self.inner.lock().await;
            let entry = inner
                .sessions
                .get(session_id)
                .ok_or(GooglePhotosError::SessionNotFound)?;
            (
                entry.status.state == PickerState::Waiting && !entry.import_started,
                entry.artist_id.clone(),
                entry.acting_profile.clone(),
                entry.status.clone(),
            )
        };
        if !needs_poll {
            return Ok(snapshot);
        }

        let access_token = self.valid_access_token().await?;
        let url = format!(
            "{}/v1/sessions/{}",
            self.picker_base_url,
            url_encode(session_id)
        );
        let response = self
            .api_client
            .get(&url)
            .bearer_auth(&access_token)
            .send()
            .await
            .map_err(|_| GooglePhotosError::Upstream("google_photos_unreachable"))?;
        if response.status() == reqwest::StatusCode::UNAUTHORIZED {
            self.inner.lock().await.tokens = None;
            return Err(GooglePhotosError::NotConnected);
        }
        if !response.status().is_success() {
            return Err(GooglePhotosError::Upstream("google_photos_picker_failed"));
        }
        let bytes = response
            .bytes()
            .await
            .map_err(|_| GooglePhotosError::Upstream("google_photos_picker_failed"))?;
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct PollResponse {
            #[serde(default)]
            media_items_set: bool,
        }
        let polled: PollResponse = serde_json::from_slice(&bytes)
            .map_err(|_| GooglePhotosError::Upstream("google_photos_picker_failed"))?;
        if !polled.media_items_set {
            return Ok(snapshot);
        }

        let updated = {
            let mut inner = self.inner.lock().await;
            let Some(entry) = inner.sessions.get_mut(session_id) else {
                return Err(GooglePhotosError::SessionNotFound);
            };
            if entry.import_started {
                return Ok(entry.status.clone());
            }
            entry.import_started = true;
            entry.status.state = PickerState::Importing;
            entry.status.clone()
        };

        let service = Arc::clone(self);
        let state = app_state.clone();
        let sid = session_id.to_owned();
        tokio::spawn(async move {
            service
                .run_import(state, sid, artist_id, acting_profile)
                .await;
        });

        Ok(updated)
    }

    async fn run_import(
        self: Arc<Self>,
        app_state: AppState,
        session_id: String,
        artist_id: String,
        acting_profile: String,
    ) {
        let access_token = match self.valid_access_token().await {
            Ok(token) => token,
            Err(err) => {
                self.finish_error(&session_id, err.code()).await;
                return;
            }
        };

        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct MediaFile {
            base_url: String,
            filename: Option<String>,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct MediaItem {
            #[serde(rename = "type")]
            kind: Option<String>,
            media_file: Option<MediaFile>,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct ListResponse {
            #[serde(default)]
            media_items: Vec<MediaItem>,
            next_page_token: Option<String>,
        }

        let mut items = Vec::new();
        let mut page_token: Option<String> = None;
        loop {
            let mut url = format!(
                "{}/v1/mediaItems?sessionId={}&pageSize=100",
                self.picker_base_url,
                url_encode(&session_id)
            );
            if let Some(token) = &page_token {
                url.push_str("&pageToken=");
                url.push_str(&url_encode(token));
            }
            let response = match self
                .api_client
                .get(&url)
                .bearer_auth(&access_token)
                .send()
                .await
            {
                Ok(resp) if resp.status().is_success() => resp,
                _ => {
                    self.finish_error(&session_id, "google_photos_list_failed")
                        .await;
                    return;
                }
            };
            let Ok(bytes) = response.bytes().await else {
                self.finish_error(&session_id, "google_photos_list_failed")
                    .await;
                return;
            };
            let Ok(list) = serde_json::from_slice::<ListResponse>(&bytes) else {
                self.finish_error(&session_id, "google_photos_list_failed")
                    .await;
                return;
            };
            items.extend(list.media_items);
            page_token = list.next_page_token.filter(|t| !t.is_empty());
            if page_token.is_none() {
                break;
            }
        }

        let total = u32::try_from(items.len()).unwrap_or(u32::MAX);
        self.update_session(&session_id, |s| s.total = total).await;

        for item in items {
            let is_photo = item
                .kind
                .as_deref()
                .is_none_or(|kind| kind.eq_ignore_ascii_case("PHOTO"));
            let Some(file) = item.media_file else {
                self.update_session(&session_id, |s| s.skipped += 1).await;
                continue;
            };
            if !is_photo {
                self.update_session(&session_id, |s| s.skipped += 1).await;
                continue;
            }
            match self
                .download_and_import(
                    &app_state,
                    &access_token,
                    &file.base_url,
                    file.filename,
                    &artist_id,
                    &acting_profile,
                )
                .await
            {
                Ok(Imported::Created(_)) => {
                    self.update_session(&session_id, |s| s.added += 1).await;
                }
                Ok(Imported::Existing(_, guard)) => {
                    drop(guard);
                    self.update_session(&session_id, |s| s.existed += 1).await;
                }
                Err(()) => {
                    self.update_session(&session_id, |s| s.failed += 1).await;
                }
            }
        }

        // Best-effort cleanup of the Picker session at Google.
        let delete_url = format!(
            "{}/v1/sessions/{}",
            self.picker_base_url,
            url_encode(&session_id)
        );
        let _ = self
            .api_client
            .delete(&delete_url)
            .bearer_auth(&access_token)
            .send()
            .await;

        self.update_session(&session_id, |s| s.state = PickerState::Done)
            .await;
    }

    async fn download_and_import(
        &self,
        app_state: &AppState,
        access_token: &str,
        base_url: &str,
        filename: Option<String>,
        artist_id: &str,
        acting_profile: &str,
    ) -> Result<Imported, ()> {
        let download_url = if self.allow_any_download_host {
            append_download_suffix(base_url)
        } else {
            validate_media_download_url(base_url).map_err(|_| ())?
        };
        let response = self
            .media_client
            .get(&download_url)
            .bearer_auth(access_token)
            .send()
            .await
            .map_err(|_| ())?;
        if !response.status().is_success() {
            return Err(());
        }
        let mut writer = app_state.media.begin().await.map_err(|_| ())?;
        let mut stream = response.bytes_stream();
        let mut total_bytes: u64 = 0;
        let max_bytes = u64::try_from(MAX_UPLOAD_BYTES).unwrap_or(u64::MAX);
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| ())?;
            total_bytes =
                total_bytes.saturating_add(u64::try_from(chunk.len()).unwrap_or(u64::MAX));
            if total_bytes > max_bytes {
                return Err(());
            }
            writer.write(&chunk).await.map_err(|_| ())?;
        }
        let staged = writer.finish().await.map_err(|_| ())?;
        if staged.size == 0 {
            return Err(());
        }
        let mime_type = sniff_image_mime(&staged.head).ok_or(())?;
        let original_filename = filename
            .filter(|name| !name.is_empty())
            .map(|name| name.chars().take(MAX_FILENAME_CHARS).collect());
        let upload = Upload {
            staged,
            acting_profile: acting_profile.to_owned(),
            original_filename,
            mime_type,
        };
        import::create_artwork(
            app_state,
            upload,
            NewArtwork {
                artist_id: artist_id.to_owned(),
                origin: Origin::Paper,
                on_duplicate: OnDuplicate::Skip,
            },
        )
        .await
        .map_err(|_| ())
    }

    async fn update_session(
        &self,
        session_id: &str,
        update: impl FnOnce(&mut PickerSessionStatus),
    ) {
        if let Some(entry) = self.inner.lock().await.sessions.get_mut(session_id) {
            update(&mut entry.status);
        }
    }

    async fn finish_error(&self, session_id: &str, code: &str) {
        self.update_session(session_id, |s| {
            s.state = PickerState::Error;
            s.error_code = Some(code.to_owned());
        })
        .await;
    }
}

/// Validates that a Picker `baseUrl` is strictly `https://` on `googleusercontent.com` (or a
/// subdomain of it), with no userinfo, preventing SSRF. Appends `=d` to download original bytes.
pub fn validate_media_download_url(base_url: &str) -> Result<String, &'static str> {
    let rest = base_url.strip_prefix("https://").ok_or("invalid_scheme")?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return Err("invalid_authority");
    }
    let host = authority
        .strip_suffix(":443")
        .unwrap_or(authority)
        .to_ascii_lowercase();
    let allowed = host == "googleusercontent.com" || host.ends_with(".googleusercontent.com");
    if !allowed {
        return Err("invalid_host");
    }
    Ok(append_download_suffix(base_url))
}

fn append_download_suffix(base_url: &str) -> String {
    if base_url.ends_with("=d") {
        base_url.to_owned()
    } else {
        format!("{base_url}=d")
    }
}

/// Resolves the OAuth callback URI from an explicit override or the request's validated host.
pub fn resolve_redirect_uri(
    override_uri: Option<&str>,
    headers: &axum::http::HeaderMap,
) -> Option<String> {
    if let Some(uri) = override_uri {
        return Some(uri.to_owned());
    }
    let authority = headers
        .get("x-forwarded-host")
        .and_then(|value| value.to_str().ok())
        .and_then(|list| list.split(',').next())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .or_else(|| {
            headers
                .get(axum::http::header::HOST)
                .and_then(|value| value.to_str().ok())
                .map(str::trim)
                .filter(|value| !value.is_empty())
        })?;
    let lower = authority.to_ascii_lowercase();
    let scheme = if lower.starts_with("localhost")
        || lower.starts_with("127.")
        || lower.starts_with("[::1]")
    {
        "http"
    } else {
        "https"
    };
    Some(format!("{scheme}://{authority}/api/google-photos/callback"))
}

fn random_b64url(len: usize) -> String {
    let mut bytes = vec![0u8; len];
    getrandom::fill(&mut bytes).expect("OS CSPRNG is available");
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn pkce_pair() -> (String, String) {
    let verifier = random_b64url(32);
    let digest = Sha256::digest(verifier.as_bytes());
    let challenge = URL_SAFE_NO_PAD.encode(digest);
    (verifier, challenge)
}

fn parse_google_duration_ms(raw: &str) -> Option<u64> {
    let secs = raw.strip_suffix('s')?.parse::<f64>().ok()?;
    if !secs.is_finite() || secs <= 0.0 {
        return None;
    }
    Some((secs * 1000.0).round() as u64)
}

fn url_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(char::from(byte));
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_google_media_hosts_only() {
        assert_eq!(
            validate_media_download_url("https://lh3.googleusercontent.com/abc/def").unwrap(),
            "https://lh3.googleusercontent.com/abc/def=d"
        );
        assert_eq!(
            validate_media_download_url("https://lh3.googleusercontent.com:443/abc=d").unwrap(),
            "https://lh3.googleusercontent.com:443/abc=d"
        );
        assert!(validate_media_download_url("http://lh3.googleusercontent.com/abc").is_err());
        assert!(validate_media_download_url("https://evil.example/abc").is_err());
        assert!(
            validate_media_download_url("https://googleusercontent.com.evil.example/abc").is_err()
        );
        assert!(validate_media_download_url("https://user@lh3.googleusercontent.com/abc").is_err());
        assert!(validate_media_download_url("https://127.0.0.1:4780/secret").is_err());
    }

    #[test]
    fn pkce_challenge_matches_sha256_of_verifier() {
        let (verifier, challenge) = pkce_pair();
        assert!(verifier.len() >= 43);
        let expected = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        assert_eq!(challenge, expected);
    }

    #[test]
    fn parses_google_duration_and_encodes_urls() {
        assert_eq!(parse_google_duration_ms("5s"), Some(5000));
        assert_eq!(parse_google_duration_ms("2.5s"), Some(2500));
        assert_eq!(parse_google_duration_ms("bad"), None);
        assert_eq!(url_encode("a b/c:d"), "a%20b%2Fc%3Ad");
    }

    #[test]
    fn resolves_redirect_uri_from_override_or_host() {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("host", "127.0.0.1:4780".parse().unwrap());
        assert_eq!(
            resolve_redirect_uri(None, &headers).as_deref(),
            Some("http://127.0.0.1:4780/api/google-photos/callback")
        );
        headers.insert("x-forwarded-host", "drawtrail.example.dev".parse().unwrap());
        assert_eq!(
            resolve_redirect_uri(None, &headers).as_deref(),
            Some("https://drawtrail.example.dev/api/google-photos/callback")
        );
        assert_eq!(
            resolve_redirect_uri(Some("https://custom.example/cb"), &headers).as_deref(),
            Some("https://custom.example/cb")
        );
    }
}
