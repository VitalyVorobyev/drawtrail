//! Favourites: each profile has its own.

use axum::{
    extract::{Path, State},
    http::StatusCode,
};

use super::{ActingProfile, live_artwork};
use crate::{
    error::{ApiError, ErrorBody},
    state::AppState,
};

#[utoipa::path(
    put,
    path = "/api/artworks/{id}/favorite",
    params(
        ("id" = String, Path, description = "Artwork ID"),
        ("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID: whose favourite it becomes")
    ),
    responses(
        (status = 204, description = "The artwork is a favourite of the acting profile"),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn add_favorite(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let artwork_id = live_artwork(&state.db, &id).await?;
    sqlx::query("INSERT OR IGNORE INTO favorite (profile_id, artwork_id) VALUES (?1, ?2)")
        .bind(&acting_profile)
        .bind(&artwork_id)
        .execute(&state.db)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    delete,
    path = "/api/artworks/{id}/favorite",
    params(
        ("id" = String, Path, description = "Artwork ID"),
        ("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID: whose favourite it stops being")
    ),
    responses(
        (status = 204, description = "The artwork is not a favourite of the acting profile"),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn remove_favorite(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let artwork_id = live_artwork(&state.db, &id).await?;
    sqlx::query("DELETE FROM favorite WHERE profile_id = ?1 AND artwork_id = ?2")
        .bind(&acting_profile)
        .bind(&artwork_id)
        .execute(&state.db)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
