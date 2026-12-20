//! API endpoints for the opt-in Google Photos Picker integration (ADR 0016).
//!
//! All endpoints require `CallerKind::Writer` (enforced by `access.rs`).

use std::sync::Arc;

use axum::{
    Json,
    extract::{Path, Query, State, rejection::JsonRejection},
    http::{
        HeaderMap, HeaderValue, StatusCode,
        header::{CACHE_CONTROL, CONTENT_SECURITY_POLICY, CONTENT_TYPE},
    },
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::{ActingProfile, json_body, parse_id};
use crate::{
    db,
    error::{ApiError, ErrorBody},
    google_photos::{
        GooglePhotosError, GooglePhotosService, PickerSessionCreated, PickerSessionStatus,
        resolve_redirect_uri,
    },
    state::AppState,
};

const CALLBACK_CSP: &str = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'";

#[derive(Debug, Serialize, ToSchema)]
pub struct GooglePhotosStatus {
    pub configured: bool,
    pub connected: bool,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct GooglePhotosAuthStart {
    pub auth_url: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct GooglePhotosSessionInput {
    pub artist_id: String,
}

#[derive(Debug, Deserialize)]
pub struct CallbackQuery {
    pub state: Option<String>,
    pub code: Option<String>,
    pub error: Option<String>,
}

fn require_service(state: &AppState) -> Result<Arc<GooglePhotosService>, ApiError> {
    state
        .google_photos
        .clone()
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "google_photos_not_configured"))
}

fn map_error(err: GooglePhotosError) -> ApiError {
    match err {
        GooglePhotosError::NotConnected => ApiError::new(StatusCode::CONFLICT, err.code()),
        GooglePhotosError::InvalidState => ApiError::invalid("state"),
        GooglePhotosError::SessionNotFound => ApiError::not_found(),
        GooglePhotosError::Upstream(_) => ApiError::new(StatusCode::BAD_GATEWAY, err.code()),
    }
}

fn html_page(title: &str, message: &str) -> Response {
    let body = format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\
         <title>{title}</title>\
         <style>body{{font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1.5rem;line-height:1.5}}</style>\
         </head><body><h1>{title}</h1><p>{message}</p></body></html>"
    );
    let mut response = (StatusCode::OK, body).into_response();
    let headers = response.headers_mut();
    headers.insert(
        CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    headers.insert(
        CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(CALLBACK_CSP),
    );
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    response
}

#[utoipa::path(
    get,
    path = "/api/google-photos/status",
    responses((status = 200, body = GooglePhotosStatus), (status = 403, body = ErrorBody))
)]
pub async fn get_status(State(state): State<AppState>) -> Json<GooglePhotosStatus> {
    let Some(service) = &state.google_photos else {
        return Json(GooglePhotosStatus {
            configured: false,
            connected: false,
        });
    };
    Json(GooglePhotosStatus {
        configured: true,
        connected: service.is_connected().await,
    })
}

#[utoipa::path(
    post,
    path = "/api/google-photos/auth/start",
    responses(
        (status = 200, body = GooglePhotosAuthStart),
        (status = 400, body = ErrorBody),
        (status = 403, body = ErrorBody),
        (status = 404, body = ErrorBody)
    )
)]
pub async fn start_auth(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<GooglePhotosAuthStart>, ApiError> {
    let service = require_service(&state)?;
    let redirect_uri = resolve_redirect_uri(service.redirect_uri_override(), &headers)
        .ok_or_else(|| ApiError::invalid("host"))?;
    let auth_url = service.start_auth(redirect_uri).await;
    Ok(Json(GooglePhotosAuthStart { auth_url }))
}

/// OAuth callback returned in the user's browser tab. Exchanges the authorization code in memory
/// and renders a minimal self-contained HTML page.
pub async fn auth_callback(
    State(state): State<AppState>,
    Query(query): Query<CallbackQuery>,
) -> Response {
    let Some(service) = state.google_photos.clone() else {
        return html_page(
            "Google Photos not configured",
            "Close this window and return to DrawTrail.",
        );
    };
    if query.error.is_some() {
        return html_page(
            "Connection cancelled",
            "Nothing was connected. You can close this window and return to DrawTrail.",
        );
    }
    let (Some(oauth_state), Some(code)) = (query.state.as_deref(), query.code.as_deref()) else {
        return html_page(
            "Connection failed",
            "The response from Google was incomplete. Close this window and try again from DrawTrail.",
        );
    };
    match service.complete_auth(oauth_state, code).await {
        Ok(()) => html_page(
            "Google Photos connected",
            "You can close this window and return to DrawTrail to pick your photos.",
        ),
        Err(_) => html_page(
            "Connection failed",
            "Could not finish connecting Google Photos. Close this window and try again from DrawTrail.",
        ),
    }
}

#[utoipa::path(
    post,
    path = "/api/google-photos/disconnect",
    responses((status = 200, body = GooglePhotosStatus), (status = 403, body = ErrorBody))
)]
pub async fn disconnect(State(state): State<AppState>) -> Json<GooglePhotosStatus> {
    if let Some(service) = &state.google_photos {
        service.disconnect().await;
    }
    Json(GooglePhotosStatus {
        configured: state.google_photos.is_some(),
        connected: false,
    })
}

#[utoipa::path(
    post,
    path = "/api/google-photos/sessions",
    request_body = GooglePhotosSessionInput,
    params(("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; defaults to the first profile")),
    responses(
        (status = 201, body = PickerSessionCreated),
        (status = 400, body = ErrorBody),
        (status = 403, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody),
        (status = 502, body = ErrorBody)
    )
)]
pub async fn create_session(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    body: Result<Json<GooglePhotosSessionInput>, JsonRejection>,
) -> Result<(StatusCode, Json<PickerSessionCreated>), ApiError> {
    let service = require_service(&state)?;
    let input = json_body(body)?;
    let artist_id = parse_id(&input.artist_id).ok_or_else(|| ApiError::invalid("artist_id"))?;
    if !db::profile_exists(&state.db, &artist_id).await? {
        return Err(ApiError::unknown_profile("artist_id"));
    }
    let created = service
        .create_session(artist_id, acting_profile)
        .await
        .map_err(map_error)?;
    Ok((StatusCode::CREATED, Json(created)))
}

#[utoipa::path(
    get,
    path = "/api/google-photos/sessions/{id}",
    params(("id" = String, Path, description = "Google Photos Picker session ID")),
    responses(
        (status = 200, body = PickerSessionStatus),
        (status = 403, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody),
        (status = 502, body = ErrorBody)
    )
)]
pub async fn get_session(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<PickerSessionStatus>, ApiError> {
    let service = require_service(&state)?;
    let status = service
        .session_status(&state, &id)
        .await
        .map_err(map_error)?;
    Ok(Json(status))
}
