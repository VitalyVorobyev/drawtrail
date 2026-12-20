//! The artist's story about an artwork, and other people's comments on it.
//! Two different things, stored and returned apart (ADR 0009).

use axum::{
    Extension, Json,
    extract::{Path, State, rejection::JsonRejection},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};
use utoipa::ToSchema;

use super::{
    ActingProfile,
    artworks::{Asset, AssetRow, corrupt},
    clean_text, existing_artwork, forbidden, json_body, live_artwork, parse_id,
};
use crate::{
    access::CallerKind,
    db,
    error::{ApiError, ErrorBody},
    state::AppState,
};

const MAX_STORY_CHARS: usize = 20_000;
const MAX_COMMENT_CHARS: usize = 2_000;

/// The artist's own words about an artwork: text, a recording, or both.
#[derive(Debug, Serialize, ToSchema)]
pub struct Story {
    pub id: String,
    pub artwork_id: String,
    /// Who wrote the current version.
    pub author_id: String,
    #[schema(required = true)]
    pub text: Option<String>,
    /// The recording; play it from `original_url`.
    #[schema(required = true)]
    pub audio: Option<Asset>,
    /// Version number of this content, starting at 1. Earlier versions are kept.
    pub revision: u32,
    pub created_at: String,
    /// When the current version was written.
    pub updated_at: String,
}

/// An earlier version of a story, exactly as it was.
#[derive(Debug, Serialize, ToSchema)]
pub struct StoryRevision {
    pub revision: u32,
    pub author_id: String,
    #[schema(required = true)]
    pub text: Option<String>,
    #[schema(required = true)]
    pub audio: Option<Asset>,
    pub written_at: String,
}

/// The whole story as it should be from now on. At least one of the two must be given.
#[derive(Debug, Deserialize, ToSchema)]
pub struct StoryInput {
    pub text: Option<String>,
    /// An asset of this artwork with role `audio` (upload it with `POST /api/artworks/{id}/assets`).
    pub audio_asset_id: Option<String>,
}

/// A remark on an artwork by any profile. Never the artist's voice.
#[derive(Debug, Serialize, FromRow, ToSchema)]
pub struct Comment {
    pub id: String,
    pub artwork_id: String,
    pub author_id: String,
    pub text: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct NewComment {
    pub text: String,
}

#[derive(FromRow)]
struct StoryRow {
    id: String,
    artwork_id: String,
    author_id: String,
    text: Option<String>,
    audio_asset_id: Option<String>,
    revision: i64,
    created_at: String,
    updated_at: String,
}

#[derive(FromRow)]
struct RevisionRow {
    revision: i64,
    author_id: String,
    text: Option<String>,
    audio_asset_id: Option<String>,
    written_at: String,
}

async fn load_audio(db: &SqlitePool, asset_id: Option<&str>) -> Result<Option<Asset>, ApiError> {
    let Some(asset_id) = asset_id else {
        return Ok(None);
    };
    let row: AssetRow = sqlx::query_as(
        "SELECT id, page_id, role, sha256, mime_type, size_bytes, original_filename, width, height, \
         imported_by, imported_at FROM media_asset WHERE id = ?1",
    )
    .bind(asset_id)
    .fetch_one(db)
    .await?;
    // Duplicates are reported where the asset is listed with its artwork, not here.
    row.into_api(Vec::new()).map(Some)
}

fn revision_number(revision: i64) -> Result<u32, ApiError> {
    u32::try_from(revision).map_err(|_| corrupt("revision"))
}

async fn story_row(db: &SqlitePool, artwork_id: &str) -> Result<Option<StoryRow>, sqlx::Error> {
    sqlx::query_as(
        "SELECT id, artwork_id, author_id, text, audio_asset_id, revision, created_at, updated_at \
         FROM story WHERE artwork_id = ?1",
    )
    .bind(artwork_id)
    .fetch_optional(db)
    .await
}

pub(crate) async fn load_story(
    db: &SqlitePool,
    artwork_id: &str,
) -> Result<Option<Story>, ApiError> {
    let Some(row) = story_row(db, artwork_id).await? else {
        return Ok(None);
    };
    Ok(Some(Story {
        audio: load_audio(db, row.audio_asset_id.as_deref()).await?,
        revision: revision_number(row.revision)?,
        id: row.id,
        artwork_id: row.artwork_id,
        author_id: row.author_id,
        text: row.text,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }))
}

pub(crate) async fn load_comments(
    db: &SqlitePool,
    artwork_id: &str,
) -> Result<Vec<Comment>, ApiError> {
    Ok(sqlx::query_as(
        "SELECT id, artwork_id, author_id, text, created_at, updated_at \
         FROM comment WHERE artwork_id = ?1 ORDER BY id",
    )
    .bind(artwork_id)
    .fetch_all(db)
    .await?)
}

#[utoipa::path(
    put,
    path = "/api/artworks/{id}/story",
    request_body = StoryInput,
    params(
        ("id" = String, Path, description = "Artwork ID"),
        ("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; recorded as the author of this version")
    ),
    responses(
        (status = 200, description = "The story. If it existed and changed, the previous version is kept as a revision", body = Story),
        (status = 400, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn put_story(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    Path(id): Path<String>,
    body: Result<Json<StoryInput>, JsonRejection>,
) -> Result<Json<Story>, ApiError> {
    let artwork_id = live_artwork(&state.db, &id).await?;
    let input = json_body(body)?;
    let text = clean_text(input.text.as_deref(), MAX_STORY_CHARS, "text")?;
    let audio_asset_id = match input.audio_asset_id.as_deref() {
        Some(asset_id) => {
            let asset_id = parse_id(asset_id).ok_or(ApiError::invalid("audio_asset_id"))?;
            let found: Option<i64> = sqlx::query_scalar(
                "SELECT 1 FROM media_asset WHERE id = ?1 AND artwork_id = ?2 AND role = 'audio'",
            )
            .bind(&asset_id)
            .bind(&artwork_id)
            .fetch_optional(&state.db)
            .await?;
            found.ok_or(ApiError::invalid("audio_asset_id"))?;
            Some(asset_id)
        }
        None => None,
    };
    if text.is_none() && audio_asset_id.is_none() {
        return Err(ApiError::invalid("text"));
    }

    let mut tx = state.db.begin().await?;
    let current: Option<(String, Option<String>, Option<String>, String)> = sqlx::query_as(
        "SELECT id, text, audio_asset_id, author_id FROM story WHERE artwork_id = ?1",
    )
    .bind(&artwork_id)
    .fetch_optional(&mut *tx)
    .await?;
    match current {
        None => {
            sqlx::query(
                "INSERT INTO story (id, artwork_id, author_id, text, audio_asset_id) \
                 VALUES (?1, ?2, ?3, ?4, ?5)",
            )
            .bind(db::new_id())
            .bind(&artwork_id)
            .bind(&acting_profile)
            .bind(&text)
            .bind(&audio_asset_id)
            .execute(&mut *tx)
            .await?;
        }
        // Saving the same words again is not a new version.
        Some((_, old_text, old_audio, old_author))
            if old_text == text && old_audio == audio_asset_id && old_author == acting_profile => {}
        Some((story_id, ..)) => {
            sqlx::query(
                "INSERT INTO story_revision \
                 (story_id, revision, author_id, text, audio_asset_id, written_at) \
                 SELECT id, revision, author_id, text, audio_asset_id, updated_at \
                 FROM story WHERE id = ?1",
            )
            .bind(&story_id)
            .execute(&mut *tx)
            .await?;
            sqlx::query(
                "UPDATE story SET author_id = ?1, text = ?2, audio_asset_id = ?3, \
                 revision = revision + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') \
                 WHERE id = ?4",
            )
            .bind(&acting_profile)
            .bind(&text)
            .bind(&audio_asset_id)
            .bind(&story_id)
            .execute(&mut *tx)
            .await?;
        }
    }
    tx.commit().await?;

    load_story(&state.db, &artwork_id)
        .await?
        .map(Json)
        .ok_or_else(|| ApiError::internal("story", "missing after write"))
}

#[utoipa::path(
    get,
    path = "/api/artworks/{id}/story/revisions",
    params(("id" = String, Path, description = "Artwork ID")),
    responses(
        (status = 200, description = "Earlier versions of the story, oldest first; empty when it was never edited", body = [StoryRevision]),
        (status = 404, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn list_story_revisions(
    State(state): State<AppState>,
    caller: Option<Extension<CallerKind>>,
    Path(id): Path<String>,
) -> Result<Json<Vec<StoryRevision>>, ApiError> {
    let caller = caller.map_or(CallerKind::Writer, |Extension(kind)| kind);
    let (artwork_id, trashed) = existing_artwork(&state.db, &id).await?;
    if trashed && !caller.can_see_trashed() {
        return Err(ApiError::not_found());
    }
    let rows: Vec<RevisionRow> = sqlx::query_as(
        "SELECT r.revision, r.author_id, r.text, r.audio_asset_id, r.written_at \
         FROM story_revision r JOIN story s ON s.id = r.story_id \
         WHERE s.artwork_id = ?1 ORDER BY r.revision",
    )
    .bind(&artwork_id)
    .fetch_all(&state.db)
    .await?;
    let mut revisions = Vec::with_capacity(rows.len());
    for row in rows {
        revisions.push(StoryRevision {
            revision: revision_number(row.revision)?,
            audio: load_audio(&state.db, row.audio_asset_id.as_deref()).await?,
            author_id: row.author_id,
            text: row.text,
            written_at: row.written_at,
        });
    }
    Ok(Json(revisions))
}

#[utoipa::path(
    get,
    path = "/api/artworks/{id}/comments",
    params(("id" = String, Path, description = "Artwork ID")),
    responses(
        (status = 200, description = "Comments, oldest first", body = [Comment]),
        (status = 404, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn list_comments(
    State(state): State<AppState>,
    caller: Option<Extension<CallerKind>>,
    Path(id): Path<String>,
) -> Result<Json<Vec<Comment>>, ApiError> {
    let caller = caller.map_or(CallerKind::Writer, |Extension(kind)| kind);
    let (artwork_id, trashed) = existing_artwork(&state.db, &id).await?;
    if trashed && !caller.can_see_trashed() {
        return Err(ApiError::not_found());
    }
    load_comments(&state.db, &artwork_id).await.map(Json)
}

#[utoipa::path(
    post,
    path = "/api/artworks/{id}/comments",
    request_body = NewComment,
    params(
        ("id" = String, Path, description = "Artwork ID"),
        ("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; recorded as the author")
    ),
    responses(
        (status = 201, body = Comment),
        (status = 400, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn add_comment(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    Path(id): Path<String>,
    body: Result<Json<NewComment>, JsonRejection>,
) -> Result<(StatusCode, Json<Comment>), ApiError> {
    let artwork_id = live_artwork(&state.db, &id).await?;
    let new = json_body(body)?;
    let text =
        clean_text(Some(&new.text), MAX_COMMENT_CHARS, "text")?.ok_or(ApiError::invalid("text"))?;

    let comment_id = db::new_id();
    sqlx::query("INSERT INTO comment (id, artwork_id, author_id, text) VALUES (?1, ?2, ?3, ?4)")
        .bind(&comment_id)
        .bind(&artwork_id)
        .bind(&acting_profile)
        .bind(&text)
        .execute(&state.db)
        .await?;
    let comment: Comment = sqlx::query_as(
        "SELECT id, artwork_id, author_id, text, created_at, updated_at FROM comment WHERE id = ?1",
    )
    .bind(&comment_id)
    .fetch_one(&state.db)
    .await?;
    Ok((StatusCode::CREATED, Json(comment)))
}

#[utoipa::path(
    delete,
    path = "/api/comments/{id}",
    params(
        ("id" = String, Path, description = "Comment ID"),
        ("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; must be the comment's author")
    ),
    responses(
        (status = 204, description = "Deleted"),
        (status = 403, description = "`not_author`: only the author deletes a comment", body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn delete_comment(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let comment_id = parse_id(&id).ok_or(ApiError::not_found())?;
    let author_id: String = sqlx::query_scalar("SELECT author_id FROM comment WHERE id = ?1")
        .bind(&comment_id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(ApiError::not_found())?;
    if author_id != acting_profile {
        return Err(forbidden("not_author"));
    }
    sqlx::query("DELETE FROM comment WHERE id = ?1")
        .bind(&comment_id)
        .execute(&state.db)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
