use axum::{Json, extract::State};
use serde::Serialize;
use utoipa::ToSchema;

use crate::{
    error::{ApiError, ErrorBody},
    state::AppState,
};

/// What this server does with the library. Only `primary` exists until ADR 0012 is implemented.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryRole {
    Primary,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct Library {
    /// Stable library ID (UUIDv7). Survives export and restore.
    pub id: String,
    pub name: String,
    pub role: LibraryRole,
}

#[utoipa::path(
    get,
    path = "/api/library",
    responses((status = 200, body = Library), (status = 500, body = ErrorBody))
)]
pub async fn get_library(State(state): State<AppState>) -> Result<Json<Library>, ApiError> {
    let (id, name): (String, String) = sqlx::query_as("SELECT id, name FROM library")
        .fetch_one(&state.db)
        .await?;
    Ok(Json(Library {
        id,
        name,
        role: LibraryRole::Primary,
    }))
}
