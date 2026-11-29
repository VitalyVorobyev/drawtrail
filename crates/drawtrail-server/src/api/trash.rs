//! The trash (DOMAIN_MODEL, Deletion): deleting an artwork only hides it, with everything
//! attached left intact for undo. An adult empties the trash; only then are rows deleted,
//! and a file leaves the disk only when no artwork at all refers to it any more.

use axum::{
    Json,
    extract::{Path, Query, State, rejection::JsonRejection, rejection::QueryRejection},
};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};

use super::{
    ActingProfile,
    artworks::{ArtworkDetail, ArtworkList, ArtworkSort, Selection, load_artwork, select_artworks},
    existing_artwork, forbidden, json_body, profiles,
};
use crate::{
    error::{ApiError, ErrorBody},
    state::AppState,
};

/// What emptying the trash deletes, children before parents: every reference is a foreign key.
const EMPTY_TRASH: [&str; 9] = [
    "DELETE FROM favorite WHERE artwork_id IN (SELECT id FROM artwork WHERE trashed_at IS NOT NULL)",
    // The tags themselves stay, also the ones nothing carries any more: they are the
    // family's vocabulary, and only deleting a tag removes it.
    "UPDATE tag SET cover_artwork_id = NULL \
     WHERE cover_artwork_id IN (SELECT id FROM artwork WHERE trashed_at IS NOT NULL)",
    "DELETE FROM artwork_tag \
     WHERE artwork_id IN (SELECT id FROM artwork WHERE trashed_at IS NOT NULL)",
    "DELETE FROM comment WHERE artwork_id IN (SELECT id FROM artwork WHERE trashed_at IS NOT NULL)",
    "DELETE FROM story_revision WHERE story_id IN ( \
         SELECT s.id FROM story s JOIN artwork a ON a.id = s.artwork_id \
         WHERE a.trashed_at IS NOT NULL)",
    "DELETE FROM story WHERE artwork_id IN (SELECT id FROM artwork WHERE trashed_at IS NOT NULL)",
    "DELETE FROM media_asset \
     WHERE artwork_id IN (SELECT id FROM artwork WHERE trashed_at IS NOT NULL) \
        OR page_id IN (SELECT p.id FROM page p JOIN artwork a ON a.id = p.artwork_id \
                       WHERE a.trashed_at IS NOT NULL)",
    "UPDATE artwork SET cover_page_id = NULL WHERE trashed_at IS NOT NULL",
    "DELETE FROM page WHERE artwork_id IN (SELECT id FROM artwork WHERE trashed_at IS NOT NULL)",
];

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct TrashQuery {
    /// `next_cursor` of the previous page.
    pub cursor: Option<String>,
    /// Page size, 1 to 200. Default 60.
    pub limit: Option<u32>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct EmptyTrash {
    /// The acting profile's PIN. Required when that profile has one.
    pub pin: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TrashEmptied {
    pub artworks_deleted: u32,
    /// Files removed from disk. Files still used by another artwork are kept.
    pub files_deleted: u32,
}

async fn set_trashed(
    state: &AppState,
    id: &str,
    acting_profile: &str,
    trashed: bool,
) -> Result<Json<ArtworkDetail>, ApiError> {
    let (artwork_id, is_trashed) = existing_artwork(&state.db, id).await?;
    if is_trashed != trashed {
        sqlx::query(
            "UPDATE artwork SET updated_by = ?1, \
             trashed_at = CASE WHEN ?3 THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') END, \
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?2",
        )
        .bind(acting_profile)
        .bind(&artwork_id)
        .bind(trashed)
        .execute(&state.db)
        .await?;
    }
    load_artwork(state, &artwork_id, acting_profile)
        .await
        .map(Json)
}

#[utoipa::path(
    delete,
    path = "/api/artworks/{id}",
    params(
        ("id" = String, Path, description = "Artwork ID"),
        ("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; defaults to the first profile")
    ),
    responses(
        (status = 200, description = "The artwork, now in the trash (`trashed_at` set). Nothing is deleted", body = ArtworkDetail),
        (status = 404, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn trash_artwork(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    Path(id): Path<String>,
) -> Result<Json<ArtworkDetail>, ApiError> {
    set_trashed(&state, &id, &acting_profile, true).await
}

#[utoipa::path(
    post,
    path = "/api/artworks/{id}/restore",
    params(
        ("id" = String, Path, description = "Artwork ID"),
        ("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; defaults to the first profile")
    ),
    responses(
        (status = 200, description = "The artwork, out of the trash", body = ArtworkDetail),
        (status = 404, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn restore_artwork(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    Path(id): Path<String>,
) -> Result<Json<ArtworkDetail>, ApiError> {
    set_trashed(&state, &id, &acting_profile, false).await
}

#[utoipa::path(
    get,
    path = "/api/trash",
    params(
        TrashQuery,
        ("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; defaults to the first profile")
    ),
    responses(
        (status = 200, description = "Artworks in the trash, newest import first", body = ArtworkList),
        (status = 400, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn list_trash(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    query: Result<Query<TrashQuery>, QueryRejection>,
) -> Result<Json<ArtworkList>, ApiError> {
    let Query(query) = query.map_err(|_| ApiError::invalid("query"))?;
    let selection = Selection {
        acting_profile,
        trashed: true,
        artist: None,
        favorites_only: false,
        tag_keys: Vec::new(),
        untagged: false,
        group_by_tag: false,
        sort: ArtworkSort::Imported,
        cursor: query.cursor,
        limit: query.limit,
    };
    select_artworks(&state, selection).await.map(Json)
}

#[utoipa::path(
    post,
    path = "/api/trash/empty",
    request_body = EmptyTrash,
    params(("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; must be an adult")),
    responses(
        (status = 200, body = TrashEmptied),
        (status = 400, body = ErrorBody),
        (status = 403, description = "`adult_required`, `pin_required` or `pin_incorrect`", body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn empty_trash(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    body: Result<Json<EmptyTrash>, JsonRejection>,
) -> Result<Json<TrashEmptied>, ApiError> {
    let request = json_body(body)?;
    if !profiles::is_adult(&state.db, &acting_profile).await? {
        return Err(forbidden("adult_required"));
    }
    profiles::require_pin(&state.db, &acting_profile, request.pin).await?;

    // No import may commit a file and then find it removed before its row exists.
    let _removing = state.store_lock.write().await;
    let mut tx = state.db.begin().await?;
    let hashes: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT sha256 FROM media_asset \
         WHERE artwork_id IN (SELECT id FROM artwork WHERE trashed_at IS NOT NULL) \
            OR page_id IN (SELECT p.id FROM page p JOIN artwork a ON a.id = p.artwork_id \
                           WHERE a.trashed_at IS NOT NULL)",
    )
    .fetch_all(&mut *tx)
    .await?;
    for statement in EMPTY_TRASH {
        sqlx::query(statement).execute(&mut *tx).await?;
    }
    let artworks_deleted = sqlx::query("DELETE FROM artwork WHERE trashed_at IS NOT NULL")
        .execute(&mut *tx)
        .await?
        .rows_affected();

    // A file goes only when no artwork, in or out of the trash, refers to it. The trash is
    // empty now, so that means: no asset row at all.
    let mut unreferenced = Vec::new();
    for sha256 in hashes {
        let used: Option<i64> =
            sqlx::query_scalar("SELECT 1 FROM media_asset WHERE sha256 = ?1 LIMIT 1")
                .bind(&sha256)
                .fetch_optional(&mut *tx)
                .await?;
        if used.is_none() {
            unreferenced.push(sha256);
        }
    }
    // Rows first: a crash from here on leaves orphan files, never a row without bytes.
    tx.commit().await?;

    let mut files_deleted = 0;
    for sha256 in &unreferenced {
        if state.media.remove(sha256).await? {
            files_deleted += 1;
        }
        state.derivatives.forget(sha256).await;
    }
    Ok(Json(TrashEmptied {
        artworks_deleted: u32::try_from(artworks_deleted).unwrap_or(u32::MAX),
        files_deleted,
    }))
}
