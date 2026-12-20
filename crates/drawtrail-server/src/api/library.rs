use axum::{
    Extension, Json,
    extract::State,
    http::{
        HeaderMap, HeaderValue,
        header::{CACHE_CONTROL, VARY},
    },
    response::{IntoResponse, Response},
};
use serde::Serialize;
use utoipa::ToSchema;

use crate::{
    access::{CF_CLIENT_ID_HEADER, CF_EMAIL_HEADER, CF_JWT_HEADER, CallerKind},
    error::{ApiError, ErrorBody},
    state::AppState,
    sync::SyncStatus,
};

/// What this server does with the library (ADR 0012).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryRole {
    /// The only writer.
    Primary,
    /// A read-only copy: every writing request answers `409 read_only_replica`.
    Replica,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct Library {
    /// Stable library ID (UUIDv7). Survives export and restore.
    pub id: String,
    pub name: String,
    pub role: LibraryRole,
    /// Whether the caller making this request may change the library (ADR 0015).
    /// Always `false` on a replica; `false` on a primary for view-only visitors.
    pub can_write: bool,
    /// Whether the opt-in Google Photos Picker API is configured for this caller (ADR 0016).
    pub google_photos_enabled: bool,
    /// For a replica: its primary and the state of the copy. Null for a primary.
    #[schema(required = true)]
    pub replica: Option<SyncStatus>,
}

#[utoipa::path(
    get,
    path = "/api/library",
    responses((status = 200, body = Library), (status = 500, body = ErrorBody))
)]
pub async fn get_library(
    State(state): State<AppState>,
    caller: Option<Extension<CallerKind>>,
) -> Result<Response, ApiError> {
    let (id, name): (String, String) = sqlx::query_as("SELECT id, name FROM library")
        .fetch_one(&state.db)
        .await?;
    let replica = state.replica.as_ref().map(|replica| replica.status());
    let caller = caller.map_or(CallerKind::Writer, |Extension(kind)| kind);
    let can_write = replica.is_none() && caller.can_write();
    let mut response_headers = HeaderMap::new();
    response_headers.insert(CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    response_headers.insert(VARY, HeaderValue::from_static(const_vary_header()));
    Ok((
        response_headers,
        Json(Library {
            id,
            name,
            role: if replica.is_some() {
                LibraryRole::Replica
            } else {
                LibraryRole::Primary
            },
            can_write,
            google_photos_enabled: can_write && state.google_photos.is_some(),
            replica,
        }),
    )
        .into_response())
}

const fn const_vary_header() -> &'static str {
    let _ = (CF_EMAIL_HEADER, CF_CLIENT_ID_HEADER, CF_JWT_HEADER);
    "Cf-Access-Authenticated-User-Email, Cf-Access-Client-Id, Cf-Access-Jwt-Assertion"
}
