//! JSON API under `/api`. The Rust types here are the contract (ADR 0006).

pub mod artworks;
pub mod details;
pub mod export;
pub mod favorites;
pub mod google_photos;
pub mod health;
pub mod library;
pub mod media;
pub mod pages;
pub mod profiles;
mod request_log;
pub mod stories;
pub mod sync;
pub mod tags;
pub mod trash;
pub mod upload;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, FromRequestParts, rejection::JsonRejection},
    http::{StatusCode, request::Parts},
    routing::{delete, get, patch, post, put},
};
use serde::{Deserialize, Deserializer};
use sqlx::SqlitePool;
use utoipa::OpenApi;
use uuid::Uuid;

use crate::{db, error::ApiError, hosts, state::AppState};

/// Largest accepted request body: phone photos and project files, streamed to disk.
pub const MAX_UPLOAD_BYTES: usize = 512 * 1024 * 1024;

/// Header naming the acting profile. Not a security mechanism (see SYSTEM_DESIGN).
pub const PROFILE_HEADER: &str = "x-drawtrail-profile";

/// Builds the API router. The web app is added by [`crate::web::with_web_app`].
pub fn app(state: AppState) -> Router {
    let uploads = DefaultBodyLimit::max(MAX_UPLOAD_BYTES);
    let api = Router::new()
        .route("/health", get(health::health))
        .route("/library", get(library::get_library))
        .route(
            "/profiles",
            get(profiles::list_profiles).post(profiles::create_profile),
        )
        .route("/profiles/{id}", patch(profiles::update_profile))
        .route("/profiles/{id}/pin", put(profiles::set_pin))
        .route("/profiles/{id}/verify-pin", post(profiles::verify_pin))
        .route(
            "/artworks",
            get(artworks::list_artworks)
                .post(upload::create_artwork)
                .layer(uploads),
        )
        .route(
            "/artworks/{id}",
            get(artworks::get_artwork)
                .patch(details::update_artwork)
                .delete(trash::trash_artwork),
        )
        .route("/artworks/{id}/restore", post(trash::restore_artwork))
        .route(
            "/artworks/{id}/pages",
            post(upload::add_page).layer(uploads),
        )
        .route("/artworks/{id}/pages/order", put(pages::reorder_pages))
        .route(
            "/artworks/{id}/assets",
            post(upload::add_attachment).layer(uploads),
        )
        .route(
            "/artworks/{id}/favorite",
            put(favorites::add_favorite).delete(favorites::remove_favorite),
        )
        .route("/artworks/{id}/tags", put(tags::set_artwork_tags))
        .route("/artworks/{id}/story", put(stories::put_story))
        .route(
            "/artworks/{id}/story/revisions",
            get(stories::list_story_revisions),
        )
        .route(
            "/artworks/{id}/comments",
            get(stories::list_comments).post(stories::add_comment),
        )
        .route("/comments/{id}", delete(stories::delete_comment))
        .route(
            "/pages/{id}",
            patch(pages::update_page).delete(pages::delete_page),
        )
        .route(
            "/pages/{id}/correction",
            put(pages::put_correction).delete(pages::delete_correction),
        )
        .route("/pages/{id}/thumb", get(pages::get_page_thumb))
        .route("/pages/{id}/preview", get(pages::get_page_preview))
        .route("/assets/{id}", delete(upload::delete_attachment))
        .route("/tags", get(tags::list_tags))
        .route("/tags/bulk", post(tags::bulk_tags))
        .route(
            "/tags/{id}",
            patch(tags::update_tag).delete(tags::delete_tag),
        )
        .route("/tags/{id}/merge", post(tags::merge_tag))
        .route("/trash", get(trash::list_trash))
        .route("/trash/empty", post(trash::empty_trash))
        .route("/media/{sha256}/original", get(media::get_original))
        .route("/media/{sha256}/thumb", get(media::get_thumb))
        .route("/media/{sha256}/preview", get(media::get_preview))
        .route("/export", get(export::export))
        .route("/google-photos/status", get(google_photos::get_status))
        .route("/google-photos/auth/start", post(google_photos::start_auth))
        .route("/google-photos/callback", get(google_photos::auth_callback))
        .route("/google-photos/disconnect", post(google_photos::disconnect))
        .route(
            "/google-photos/sessions",
            post(google_photos::create_session),
        )
        .route(
            "/google-photos/sessions/{id}",
            get(google_photos::get_session),
        )
        .route("/sync/revision", get(sync::get_revision))
        .route("/sync/snapshot", get(sync::get_snapshot))
        .route("/sync/originals", get(sync::list_originals))
        .route("/sync/status", get(sync::get_status))
        .route("/sync/pull", post(sync::pull))
        .fallback(|| async { ApiError::not_found() })
        // Per-email / service-token write control on a primary behind Cloudflare Access (ADR 0015).
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            crate::access::enforce_write_access,
        ))
        // One layer over every method and path: a replica changes nothing (ADR 0012).
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            sync::refuse_writes_on_replica,
        ))
        // Before the replica's refusal: a foreign page learns nothing about this server.
        .layer(axum::middleware::from_fn(refuse_foreign_origins))
        // Every request, reads too: a name this server does not answer to is refused (DNS
        // rebinding).
        .layer(axum::middleware::from_fn_with_state(
            state.allowed_hosts.clone(),
            hosts::refuse_unknown_hosts,
        ))
        // Security headers and default `private, no-store` caching on every API response,
        // including 401/403/404 refusals.
        .layer(axum::middleware::from_fn(add_security_headers))
        // Outermost, so refusals are logged too.
        .layer(axum::middleware::from_fn(request_log::log_request));
    Router::new().nest("/api", api).with_state(state)
}

/// Applies baseline security headers and default `private, no-store` caching to API responses.
/// Preserves stricter or endpoint-specific `Content-Security-Policy` and `Cache-Control` headers
/// (for example `/media/*`'s sandbox policy and immutable cache).
pub async fn add_security_headers(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    use axum::http::{
        HeaderValue,
        header::{
            CACHE_CONTROL, CONTENT_SECURITY_POLICY, REFERRER_POLICY, X_CONTENT_TYPE_OPTIONS,
            X_FRAME_OPTIONS,
        },
    };
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers
        .entry(X_CONTENT_TYPE_OPTIONS)
        .or_insert(HeaderValue::from_static("nosniff"));
    headers.insert(X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    headers
        .entry(CONTENT_SECURITY_POLICY)
        .or_insert(HeaderValue::from_static(
            "default-src 'none'; frame-ancestors 'none'",
        ));
    headers
        .entry(CACHE_CONTROL)
        .or_insert(HeaderValue::from_static("private, no-store"));
    response
}

#[derive(OpenApi)]
#[openapi(
    info(
        title = "DrawTrail API",
        description = "Private home-server API. Generated from the server's Rust types."
    ),
    paths(
        health::health,
        library::get_library,
        profiles::list_profiles,
        profiles::create_profile,
        profiles::update_profile,
        profiles::set_pin,
        profiles::verify_pin,
        artworks::list_artworks,
        artworks::get_artwork,
        upload::create_artwork,
        upload::add_page,
        upload::add_attachment,
        upload::delete_attachment,
        details::update_artwork,
        pages::reorder_pages,
        pages::update_page,
        pages::delete_page,
        pages::put_correction,
        pages::delete_correction,
        pages::get_page_thumb,
        pages::get_page_preview,
        favorites::add_favorite,
        favorites::remove_favorite,
        tags::set_artwork_tags,
        tags::list_tags,
        tags::bulk_tags,
        tags::update_tag,
        tags::merge_tag,
        tags::delete_tag,
        stories::put_story,
        stories::list_story_revisions,
        stories::list_comments,
        stories::add_comment,
        stories::delete_comment,
        trash::trash_artwork,
        trash::restore_artwork,
        trash::list_trash,
        trash::empty_trash,
        media::get_original,
        media::get_thumb,
        media::get_preview,
        export::export,
        google_photos::get_status,
        google_photos::start_auth,
        google_photos::disconnect,
        google_photos::create_session,
        google_photos::get_session,
        sync::get_revision,
        sync::get_snapshot,
        sync::list_originals,
        sync::get_status,
        sync::pull,
    )
)]
struct ApiDoc;

/// The OpenAPI document as pretty-printed JSON.
pub fn openapi_json() -> String {
    ApiDoc::openapi()
        .to_pretty_json()
        .expect("the OpenAPI document serialises")
}

/// Refuses a changing request that a browser sent from a page of another site:
/// `403 { "code": "foreign_origin" }`.
///
/// Browsers name the page's origin in `Origin` on every POST, PUT, PATCH and DELETE. Without a
/// login, this is what stops a page elsewhere on the web from posting to the home server
/// through the family's own browser. Requests without `Origin` (curl, the iOS Shortcut, a
/// replica pulling) pass: a browser always sends it on these methods, and a site cannot remove
/// it. Reads pass too.
///
/// The origin's host and port must equal the request's `Host`, or one entry of
/// `X-Forwarded-Host`. Cloudflare Tunnel and similar reverse proxies pass the public host on;
/// the dev server's proxy (`apps/web/vite.config.ts`) rewrites `Host` and keeps the browser's in
/// `X-Forwarded-Host`.
/// Trusting that header weakens nothing: a page of another site cannot set it on a request
/// without the server agreeing first (CORS), which it never does.
pub async fn refuse_foreign_origins(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    use axum::{http::Method, response::IntoResponse};
    let reads = matches!(
        *request.method(),
        Method::GET | Method::HEAD | Method::OPTIONS
    );
    if !reads && !same_origin(request.headers()) {
        return forbidden("foreign_origin").into_response();
    }
    next.run(request).await
}

fn same_origin(headers: &axum::http::HeaderMap) -> bool {
    use axum::http::header::{HOST, ORIGIN};
    let Some(origin) = headers.get(ORIGIN) else {
        return true;
    };
    // `null` (a sandboxed page, a file) and anything unparseable never match.
    let Some((scheme, authority)) = origin
        .to_str()
        .ok()
        .and_then(|origin| origin.split_once("://"))
    else {
        return false;
    };
    let wanted = normalise_authority(scheme, authority);
    if wanted.is_empty() {
        return false;
    }
    let host = headers.get(HOST).into_iter();
    let forwarded = headers.get_all("x-forwarded-host").into_iter();
    host.chain(forwarded)
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .any(|candidate| normalise_authority(scheme, candidate.trim()) == wanted)
}

/// Lowercase host and port, without the scheme's default port.
fn normalise_authority(scheme: &str, authority: &str) -> String {
    let authority = authority.trim_end_matches('/').to_ascii_lowercase();
    let default_port = match scheme.to_ascii_lowercase().as_str() {
        "http" => Some(":80"),
        "https" => Some(":443"),
        _ => None,
    };
    match default_port.and_then(|port| authority.strip_suffix(port)) {
        Some(bare) => bare.to_owned(),
        None => authority,
    }
}

/// The profile a request acts as: the `X-Drawtrail-Profile` header, or the default profile.
pub struct ActingProfile(pub String);

impl FromRequestParts<AppState> for ActingProfile {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let Some(value) = parts.headers.get(PROFILE_HEADER) else {
            return Ok(Self(db::default_profile_id(&state.db).await?));
        };
        let id = value
            .to_str()
            .map_err(|_| ApiError::unknown_profile(PROFILE_HEADER))?;
        if db::profile_exists(&state.db, id).await? {
            Ok(Self(id.to_owned()))
        } else {
            Err(ApiError::unknown_profile(PROFILE_HEADER))
        }
    }
}

/// A UUID in the canonical form used for stored IDs, or nothing.
pub(crate) fn parse_id(text: &str) -> Option<String> {
    Uuid::try_parse(text).ok().map(|id| id.to_string())
}

/// A JSON request body, or `invalid_request` for the field `body`.
pub(crate) fn json_body<T>(body: Result<Json<T>, JsonRejection>) -> Result<T, ApiError> {
    body.map(|Json(value)| value)
        .map_err(|_| ApiError::invalid("body"))
}

/// For fields of a PATCH body that may be set to null: tells "absent" (outer `None`) from
/// "null" (`Some(None)`). Use with `#[serde(default, deserialize_with = "nullable")]`.
pub(crate) fn nullable<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

/// Trims free text; empty becomes nothing. Too long is an error for `field`.
pub(crate) fn clean_text(
    text: Option<&str>,
    max_chars: usize,
    field: &'static str,
) -> Result<Option<String>, ApiError> {
    let Some(text) = text.map(str::trim).filter(|text| !text.is_empty()) else {
        return Ok(None);
    };
    if text.chars().count() > max_chars {
        return Err(ApiError::invalid(field));
    }
    Ok(Some(text.to_owned()))
}

pub(crate) const fn conflict(code: &'static str) -> ApiError {
    ApiError::new(StatusCode::CONFLICT, code)
}

pub(crate) const fn forbidden(code: &'static str) -> ApiError {
    ApiError::new(StatusCode::FORBIDDEN, code)
}

/// Resolves a path parameter to an artwork that exists. `not_found` otherwise.
pub(crate) async fn existing_artwork(
    db: &SqlitePool,
    id: &str,
) -> Result<(String, bool), ApiError> {
    let id = parse_id(id).ok_or(ApiError::not_found())?;
    let trashed: Option<bool> =
        sqlx::query_scalar("SELECT trashed_at IS NOT NULL FROM artwork WHERE id = ?1")
            .bind(&id)
            .fetch_optional(db)
            .await?;
    trashed
        .map(|trashed| (id, trashed))
        .ok_or(ApiError::not_found())
}

/// Resolves a path parameter to an artwork that can be changed: it exists and is not in the
/// trash (`409 artwork_trashed`; restore it first).
pub(crate) async fn live_artwork(db: &SqlitePool, id: &str) -> Result<String, ApiError> {
    match existing_artwork(db, id).await? {
        (id, false) => Ok(id),
        (_, true) => Err(conflict("artwork_trashed")),
    }
}
