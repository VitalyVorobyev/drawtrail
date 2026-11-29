//! Tags: free labels shared by the family. The link to an artwork records its source and
//! whether a person confirmed it (ADR 0009).

use std::collections::BTreeSet;

use axum::{
    Json,
    extract::{Path, State, rejection::JsonRejection},
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};
use utoipa::ToSchema;

use super::{
    ActingProfile,
    artworks::{ArtworkDetail, corrupt, load_artwork},
    json_body, live_artwork,
};
use crate::{
    db,
    error::{ApiError, ErrorBody},
    state::AppState,
};

const MAX_LABEL_CHARS: usize = 50;
const MAX_TAGS_PER_ARTWORK: usize = 50;

/// Who or what supplied a tag link.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum TagSource {
    /// A person, named by `source_profile_id`.
    Profile,
    Import,
    Suggestion,
}

/// A tag on an artwork.
#[derive(Debug, Serialize, ToSchema)]
pub struct ArtworkTag {
    /// Tag ID.
    pub id: String,
    pub label: String,
    pub source: TagSource,
    #[schema(required = true)]
    pub source_profile_id: Option<String>,
    /// False for a suggestion nobody has accepted yet.
    pub confirmed: bool,
    pub created_at: String,
}

/// A tag with the number of artworks (outside the trash) that carry it.
#[derive(Debug, Serialize, FromRow, ToSchema)]
pub struct TagCount {
    pub id: String,
    pub label: String,
    #[schema(value_type = u32)]
    pub artwork_count: i64,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct TagLabels {
    /// The complete set of labels the artwork should carry. Tags are created as needed;
    /// labels differing only in case are the same tag.
    pub labels: Vec<String>,
}

/// The form under which a label is unique: trimmed and lower-cased.
pub(crate) fn label_key(label: &str) -> String {
    label.trim().to_lowercase()
}

#[derive(FromRow)]
struct ArtworkTagRow {
    id: String,
    label: String,
    source: String,
    source_profile_id: Option<String>,
    confirmed: bool,
    created_at: String,
}

pub(crate) async fn load_artwork_tags(
    db: &SqlitePool,
    artwork_id: &str,
) -> Result<Vec<ArtworkTag>, ApiError> {
    let rows: Vec<ArtworkTagRow> = sqlx::query_as(
        "SELECT t.id, t.label, l.source, l.source_profile_id, l.confirmed, l.created_at \
         FROM artwork_tag l JOIN tag t ON t.id = l.tag_id \
         WHERE l.artwork_id = ?1 ORDER BY t.label_key",
    )
    .bind(artwork_id)
    .fetch_all(db)
    .await?;
    rows.into_iter()
        .map(|row| {
            Ok(ArtworkTag {
                source: match row.source.as_str() {
                    "profile" => TagSource::Profile,
                    "import" => TagSource::Import,
                    "suggestion" => TagSource::Suggestion,
                    _ => return Err(corrupt("tag source")),
                },
                id: row.id,
                label: row.label,
                source_profile_id: row.source_profile_id,
                confirmed: row.confirmed,
                created_at: row.created_at,
            })
        })
        .collect()
}

#[utoipa::path(
    get,
    path = "/api/tags",
    responses((status = 200, description = "All tags, by label", body = [TagCount]), (status = 500, body = ErrorBody))
)]
pub async fn list_tags(State(state): State<AppState>) -> Result<Json<Vec<TagCount>>, ApiError> {
    let tags: Vec<TagCount> = sqlx::query_as(
        "SELECT t.id, t.label, \
                (SELECT COUNT(*) FROM artwork_tag l JOIN artwork a ON a.id = l.artwork_id \
                 WHERE l.tag_id = t.id AND a.trashed_at IS NULL) AS artwork_count \
         FROM tag t ORDER BY t.label_key",
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(tags))
}

#[utoipa::path(
    put,
    path = "/api/artworks/{id}/tags",
    request_body = TagLabels,
    params(
        ("id" = String, Path, description = "Artwork ID"),
        ("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; recorded as the source of added tags")
    ),
    responses(
        (status = 200, body = ArtworkDetail),
        (status = 400, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn set_artwork_tags(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    Path(id): Path<String>,
    body: Result<Json<TagLabels>, JsonRejection>,
) -> Result<Json<ArtworkDetail>, ApiError> {
    let artwork_id = live_artwork(&state.db, &id).await?;
    let wanted = json_body(body)?;

    // Key and the first spelling given for it.
    let mut labels: Vec<(String, String)> = Vec::new();
    for label in &wanted.labels {
        let label = label.trim();
        let key = label_key(label);
        if key.is_empty() || label.chars().count() > MAX_LABEL_CHARS {
            return Err(ApiError::invalid("labels"));
        }
        if !labels.iter().any(|(known, _)| *known == key) {
            labels.push((key, label.to_owned()));
        }
    }
    if labels.len() > MAX_TAGS_PER_ARTWORK {
        return Err(ApiError::invalid("labels"));
    }

    let mut tx = state.db.begin().await?;
    let mut keep = BTreeSet::new();
    for (key, label) in &labels {
        // An existing tag keeps its spelling; an existing link keeps its provenance.
        sqlx::query(
            "INSERT INTO tag (id, label, label_key, created_by) VALUES (?1, ?2, ?3, ?4) \
             ON CONFLICT (label_key) DO NOTHING",
        )
        .bind(db::new_id())
        .bind(label)
        .bind(key)
        .bind(&acting_profile)
        .execute(&mut *tx)
        .await?;
        let tag_id: String = sqlx::query_scalar("SELECT id FROM tag WHERE label_key = ?1")
            .bind(key)
            .fetch_one(&mut *tx)
            .await?;
        sqlx::query(
            "INSERT INTO artwork_tag (artwork_id, tag_id, source, source_profile_id, confirmed) \
             VALUES (?1, ?2, 'profile', ?3, 1) ON CONFLICT (artwork_id, tag_id) DO NOTHING",
        )
        .bind(&artwork_id)
        .bind(&tag_id)
        .bind(&acting_profile)
        .execute(&mut *tx)
        .await?;
        keep.insert(tag_id);
    }
    let linked: Vec<String> =
        sqlx::query_scalar("SELECT tag_id FROM artwork_tag WHERE artwork_id = ?1")
            .bind(&artwork_id)
            .fetch_all(&mut *tx)
            .await?;
    for tag_id in linked.iter().filter(|tag_id| !keep.contains(*tag_id)) {
        sqlx::query("DELETE FROM artwork_tag WHERE artwork_id = ?1 AND tag_id = ?2")
            .bind(&artwork_id)
            .bind(tag_id)
            .execute(&mut *tx)
            .await?;
    }
    delete_unused_tags(&mut tx).await?;
    db::touch_artwork(&mut tx, &artwork_id, &acting_profile).await?;
    tx.commit().await?;

    load_artwork(&state, &artwork_id, &acting_profile)
        .await
        .map(Json)
}

/// A tag nothing carries any more (not even a work in the trash) disappears.
pub(crate) async fn delete_unused_tags(
    connection: &mut sqlx::SqliteConnection,
) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM tag WHERE id NOT IN (SELECT tag_id FROM artwork_tag)")
        .execute(connection)
        .await?;
    Ok(())
}
