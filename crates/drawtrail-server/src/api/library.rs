use axum::{Json, extract::State};
use serde::Serialize;
use utoipa::ToSchema;

use crate::{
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
    /// For a replica: its primary and the state of the copy. Null for a primary.
    #[schema(required = true)]
    pub replica: Option<SyncStatus>,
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
    let replica = state.replica.as_ref().map(|replica| replica.status());
    Ok(Json(Library {
        id,
        name,
        role: if replica.is_some() {
            LibraryRole::Replica
        } else {
            LibraryRole::Primary
        },
        replica,
    }))
}
