//! JSON API under `/api`. The Rust types here are the contract (ADR 0006).

pub mod artworks;
pub mod health;
pub mod library;
pub mod media;
pub mod profiles;

use axum::{
    Router,
    extract::{DefaultBodyLimit, FromRequestParts},
    http::request::Parts,
    routing::get,
};
use utoipa::OpenApi;

use crate::{db, error::ApiError, state::AppState};

/// Largest accepted request body: phone photos and project files, streamed to disk.
pub const MAX_UPLOAD_BYTES: usize = 512 * 1024 * 1024;

/// Header naming the acting profile. Not a security mechanism (see SYSTEM_DESIGN).
pub const PROFILE_HEADER: &str = "x-drawtrail-profile";

/// Builds the application router.
pub fn app(state: AppState) -> Router {
    let api = Router::new()
        .route("/health", get(health::health))
        .route("/library", get(library::get_library))
        .route(
            "/profiles",
            get(profiles::list_profiles).post(profiles::create_profile),
        )
        .route(
            "/artworks",
            get(artworks::list_artworks)
                .post(artworks::create_artwork)
                .layer(DefaultBodyLimit::max(MAX_UPLOAD_BYTES)),
        )
        .route("/artworks/{id}", get(artworks::get_artwork))
        .route("/media/{sha256}/original", get(media::get_original))
        .route("/media/{sha256}/thumb", get(media::get_thumb))
        .route("/media/{sha256}/preview", get(media::get_preview))
        .fallback(|| async { ApiError::not_found() });
    Router::new().nest("/api", api).with_state(state)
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
        artworks::list_artworks,
        artworks::create_artwork,
        artworks::get_artwork,
        media::get_original,
        media::get_thumb,
        media::get_preview,
    )
)]
struct ApiDoc;

/// The OpenAPI document as pretty-printed JSON.
pub fn openapi_json() -> String {
    ApiDoc::openapi()
        .to_pretty_json()
        .expect("the OpenAPI document serialises")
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
