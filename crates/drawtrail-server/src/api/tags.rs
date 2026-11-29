//! Tags: free, flat labels shared by the family, and their way of grouping the wall. A tag
//! has a label, optionally a colour from a fixed palette and a chosen cover. The link to an
//! artwork records its source and whether a person confirmed it (ADR 0009).
//!
//! A tag lives until it is deleted: one that no work carries any more stays in the list.

use std::collections::BTreeSet;

use axum::{
    Json,
    extract::{Path, State, rejection::JsonRejection},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqliteConnection, SqlitePool};
use utoipa::ToSchema;

use super::{
    ActingProfile,
    artworks::{ArtworkDetail, corrupt, cover_from_columns, load_artwork},
    conflict, json_body, live_artwork, nullable, parse_id,
};
use crate::{
    db,
    error::{ApiError, ErrorBody},
    state::AppState,
};

const MAX_LABEL_CHARS: usize = 50;
const MAX_TAGS_PER_ARTWORK: usize = 50;
/// Most artworks one bulk request may name.
pub const MAX_BULK_ARTWORKS: usize = 1000;
/// Most labels one bulk request may add, and most it may remove.
const MAX_BULK_LABELS: usize = 20;

/// Who or what supplied a tag link.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum TagSource {
    /// A person, named by `source_profile_id`.
    Profile,
    Import,
    Suggestion,
}

/// A tag's colour: a key of the app's fixed palette, never a colour value.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum TagColor {
    Red,
    Orange,
    Yellow,
    Green,
    Teal,
    Blue,
    Violet,
    Pink,
}

impl TagColor {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Red => "red",
            Self::Orange => "orange",
            Self::Yellow => "yellow",
            Self::Green => "green",
            Self::Teal => "teal",
            Self::Blue => "blue",
            Self::Violet => "violet",
            Self::Pink => "pink",
        }
    }

    /// A stored key. One this version does not know (a library written by a later one)
    /// reads as no colour rather than as an error.
    pub fn parse(text: &str) -> Option<Self> {
        Some(match text {
            "red" => Self::Red,
            "orange" => Self::Orange,
            "yellow" => Self::Yellow,
            "green" => Self::Green,
            "teal" => Self::Teal,
            "blue" => Self::Blue,
            "violet" => Self::Violet,
            "pink" => Self::Pink,
            _ => return None,
        })
    }
}

/// A tag on an artwork.
#[derive(Debug, Serialize, ToSchema)]
pub struct ArtworkTag {
    /// Tag ID.
    pub id: String,
    pub label: String,
    #[schema(required = true)]
    pub color: Option<TagColor>,
    pub source: TagSource,
    #[schema(required = true)]
    pub source_profile_id: Option<String>,
    /// False for a suggestion nobody has accepted yet.
    pub confirmed: bool,
    pub created_at: String,
}

/// The picture that stands for a tag.
#[derive(Debug, Serialize, ToSchema)]
pub struct TagCover {
    /// The work it comes from.
    pub artwork_id: String,
    /// Pixel size of the picture the URL shows; null when it could not be read.
    #[schema(required = true)]
    pub width: Option<u32>,
    #[schema(required = true)]
    pub height: Option<u32>,
    pub thumbnail_url: String,
}

/// A tag, with what the works outside the trash say about it.
#[derive(Debug, Serialize, ToSchema)]
pub struct Tag {
    pub id: String,
    pub label: String,
    #[schema(required = true)]
    pub color: Option<TagColor>,
    /// How many works outside the trash carry it. Zero for a tag nothing carries any more.
    pub artwork_count: u32,
    /// The work chosen as the cover; null when none was chosen.
    #[schema(required = true)]
    pub cover_artwork_id: Option<String>,
    /// The chosen cover while that work carries the tag and is outside the trash, else the
    /// most recently added work with the tag. Null for a tag without works, or when the
    /// work has no picture.
    #[schema(required = true)]
    pub cover: Option<TagCover>,
    /// When the tag was last put on a work that is outside the trash.
    #[schema(required = true)]
    pub last_tagged_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct TagLabels {
    /// The complete set of labels the artwork should carry. Tags are created as needed;
    /// labels differing only in case are the same tag.
    pub labels: Vec<String>,
}

/// Fields to change; absent fields stay as they are. Nullable fields are cleared with null.
#[derive(Debug, Deserialize, ToSchema)]
pub struct TagPatch {
    /// The new label. `409 tag_exists` when another tag has it (in any case).
    pub label: Option<String>,
    #[serde(default, deserialize_with = "nullable")]
    #[schema(value_type = Option<TagColor>)]
    pub color: Option<Option<TagColor>>,
    /// A work outside the trash that carries the tag; null lets the newest one stand in.
    #[serde(default, deserialize_with = "nullable")]
    #[schema(value_type = Option<String>)]
    pub cover_artwork_id: Option<Option<String>>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct TagMerge {
    /// ID of the tag that takes over the works. It keeps its own label.
    pub into: String,
}

/// Tags to put on and take off many artworks at once.
#[derive(Debug, Deserialize, ToSchema)]
pub struct BulkTags {
    /// Up to 1000 artwork IDs.
    pub artwork_ids: Vec<String>,
    /// Labels to put on every artwork; tags are created as needed. Up to 20.
    #[serde(default)]
    pub add: Vec<String>,
    /// Labels to take off every artwork; a label that is no tag is ignored. Up to 20.
    #[serde(default)]
    pub remove: Vec<String>,
}

/// What a bulk change did. Every ID of the request is in exactly one list.
#[derive(Debug, Serialize, ToSchema)]
pub struct BulkTagsResult {
    /// Artworks that now carry every added tag and none of the removed ones.
    pub tagged: Vec<String>,
    /// Artworks left as they were because they are in the trash.
    pub skipped_trashed: Vec<String>,
    /// IDs that are no artwork.
    pub not_found: Vec<String>,
}

/// The form under which a label is unique: tidied and lower-cased, both by Unicode rules.
pub(crate) fn label_key(label: &str) -> String {
    tidy_label(label).to_lowercase()
}

/// A label without space around it and with every run of white space inside it as one
/// space (Unicode white space), as the web app has always sent them.
fn tidy_label(label: &str) -> String {
    label.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A label as it is stored, with its key. `invalid_request` for `field` when it is empty
/// or too long. The one rule for every way a label arrives: on a work, in bulk, by renaming.
fn clean_label(label: &str, field: &'static str) -> Result<(String, String), ApiError> {
    let label = tidy_label(label);
    let key = label.to_lowercase();
    if key.is_empty() || label.chars().count() > MAX_LABEL_CHARS {
        return Err(ApiError::invalid(field));
    }
    Ok((key, label))
}

/// Cleaned labels as (key, first spelling given), without repeats.
fn clean_labels(labels: &[String], field: &'static str) -> Result<Vec<(String, String)>, ApiError> {
    let mut cleaned: Vec<(String, String)> = Vec::new();
    for label in labels {
        let (key, label) = clean_label(label, field)?;
        if !cleaned.iter().any(|(known, _)| *known == key) {
            cleaned.push((key, label));
        }
    }
    Ok(cleaned)
}

/// The ID of the tag with this key, created with `label` when there is none. An existing
/// tag keeps its spelling.
async fn ensure_tag(
    connection: &mut SqliteConnection,
    key: &str,
    label: &str,
    profile: &str,
) -> Result<String, sqlx::Error> {
    sqlx::query(
        "INSERT INTO tag (id, label, label_key, created_by) VALUES (?1, ?2, ?3, ?4) \
         ON CONFLICT (label_key) DO NOTHING",
    )
    .bind(db::new_id())
    .bind(label)
    .bind(key)
    .bind(profile)
    .execute(&mut *connection)
    .await?;
    sqlx::query_scalar("SELECT id FROM tag WHERE label_key = ?1")
        .bind(key)
        .fetch_one(connection)
        .await
}

#[derive(FromRow)]
struct ArtworkTagRow {
    id: String,
    label: String,
    color: Option<String>,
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
        "SELECT t.id, t.label, t.color, l.source, l.source_profile_id, l.confirmed, l.created_at \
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
                color: row.color.as_deref().and_then(TagColor::parse),
                id: row.id,
                label: row.label,
                source_profile_id: row.source_profile_id,
                confirmed: row.confirmed,
                created_at: row.created_at,
            })
        })
        .collect()
}

#[derive(FromRow)]
struct TagRow {
    id: String,
    label: String,
    color: Option<String>,
    cover_artwork_id: Option<String>,
    created_at: String,
    artwork_count: i64,
    last_tagged_at: Option<String>,
    shown_artwork_id: Option<String>,
    cover_page_id: Option<String>,
    cover_correction: Option<String>,
    cover_sha256: Option<String>,
    cover_width: Option<i64>,
    cover_height: Option<i64>,
}

impl TagRow {
    fn into_api(self) -> Result<Tag, ApiError> {
        let picture = cover_from_columns(
            self.cover_page_id,
            self.cover_sha256,
            self.cover_correction.as_deref(),
            (self.cover_width, self.cover_height),
        )?;
        let cover = match (self.shown_artwork_id, picture) {
            (Some(artwork_id), Some(picture)) => Some(TagCover {
                artwork_id,
                width: picture.width,
                height: picture.height,
                thumbnail_url: picture.thumbnail_url,
            }),
            _ => None,
        };
        Ok(Tag {
            color: self.color.as_deref().and_then(TagColor::parse),
            artwork_count: u32::try_from(self.artwork_count).unwrap_or(0),
            cover,
            id: self.id,
            label: self.label,
            cover_artwork_id: self.cover_artwork_id,
            last_tagged_at: self.last_tagged_at,
            created_at: self.created_at,
        })
    }
}

/// Every tag (or the one with ID ?1), by label, with its count and cover. Works in the trash
/// count for nothing. The cover's picture is found as the wall finds a work's.
const TAGS: &str = "\
    WITH shown AS ( \
        SELECT t.id, t.label, t.label_key, t.color, t.cover_artwork_id, t.created_at, \
               (SELECT COUNT(*) FROM artwork_tag l JOIN artwork a ON a.id = l.artwork_id \
                WHERE l.tag_id = t.id AND a.trashed_at IS NULL) AS artwork_count, \
               (SELECT MAX(l.created_at) FROM artwork_tag l JOIN artwork a ON a.id = l.artwork_id \
                WHERE l.tag_id = t.id AND a.trashed_at IS NULL) AS last_tagged_at, \
               COALESCE( \
                   (SELECT a.id FROM artwork_tag l JOIN artwork a ON a.id = l.artwork_id \
                    WHERE l.tag_id = t.id AND a.id = t.cover_artwork_id AND a.trashed_at IS NULL), \
                   (SELECT MAX(a.id) FROM artwork_tag l JOIN artwork a ON a.id = l.artwork_id \
                    WHERE l.tag_id = t.id AND a.trashed_at IS NULL)) AS shown_artwork_id \
        FROM tag t WHERE ?1 IS NULL OR t.id = ?1) \
    SELECT s.id, s.label, s.color, s.cover_artwork_id, s.created_at, s.artwork_count, \
           s.last_tagged_at, s.shown_artwork_id, \
           cp.id AS cover_page_id, cp.correction AS cover_correction, \
           m.sha256 AS cover_sha256, m.width AS cover_width, m.height AS cover_height \
    FROM shown s \
    LEFT JOIN artwork a ON a.id = s.shown_artwork_id \
    LEFT JOIN page cp ON cp.id = COALESCE( \
        a.cover_page_id, \
        (SELECT p.id FROM page p WHERE p.artwork_id = a.id ORDER BY p.position LIMIT 1)) \
    LEFT JOIN media_asset m ON m.id = ( \
        SELECT m2.id FROM media_asset m2 \
        WHERE m2.role IN ('original', 'render') AND m2.page_id = cp.id \
        ORDER BY m2.id LIMIT 1) \
    ORDER BY s.label_key";

async fn load_tag(db: &SqlitePool, id: &str) -> Result<Tag, ApiError> {
    let row: Option<TagRow> = sqlx::query_as(TAGS).bind(id).fetch_optional(db).await?;
    row.ok_or(ApiError::not_found())?.into_api()
}

/// Resolves a path parameter to a tag that exists. `not_found` otherwise.
async fn existing_tag(db: &SqlitePool, id: &str) -> Result<String, ApiError> {
    let id = parse_id(id).ok_or(ApiError::not_found())?;
    let found: Option<i64> = sqlx::query_scalar("SELECT 1 FROM tag WHERE id = ?1")
        .bind(&id)
        .fetch_optional(db)
        .await?;
    found.map(|_| id).ok_or(ApiError::not_found())
}

#[utoipa::path(
    get,
    path = "/api/tags",
    responses((status = 200, description = "All tags, by label", body = [Tag]), (status = 500, body = ErrorBody))
)]
pub async fn list_tags(State(state): State<AppState>) -> Result<Json<Vec<Tag>>, ApiError> {
    let rows: Vec<TagRow> = sqlx::query_as(TAGS)
        .bind(None::<String>)
        .fetch_all(&state.db)
        .await?;
    rows.into_iter()
        .map(TagRow::into_api)
        .collect::<Result<Vec<_>, _>>()
        .map(Json)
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
    let labels = clean_labels(&wanted.labels, "labels")?;
    if labels.len() > MAX_TAGS_PER_ARTWORK {
        return Err(ApiError::invalid("labels"));
    }

    let mut tx = state.db.begin().await?;
    let mut keep = BTreeSet::new();
    for (key, label) in &labels {
        let tag_id = ensure_tag(&mut tx, key, label, &acting_profile).await?;
        // An existing link keeps its provenance.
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
    db::touch_artwork(&mut tx, &artwork_id, &acting_profile).await?;
    tx.commit().await?;

    load_artwork(&state, &artwork_id, &acting_profile)
        .await
        .map(Json)
}

#[utoipa::path(
    post,
    path = "/api/tags/bulk",
    request_body = BulkTags,
    params(("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; recorded as the source of added tags")),
    responses(
        (status = 200, body = BulkTagsResult),
        (status = 400, body = ErrorBody),
        (status = 409, description = "`too_many_tags`: a work would carry more than 50. Nothing was changed", body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn bulk_tags(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    body: Result<Json<BulkTags>, JsonRejection>,
) -> Result<Json<BulkTagsResult>, ApiError> {
    let request = json_body(body)?;
    if request.artwork_ids.is_empty() || request.artwork_ids.len() > MAX_BULK_ARTWORKS {
        return Err(ApiError::invalid("artwork_ids"));
    }
    // In the order given, each once.
    let mut ids: Vec<String> = Vec::with_capacity(request.artwork_ids.len());
    let mut seen = BTreeSet::new();
    for text in &request.artwork_ids {
        let id = parse_id(text).ok_or(ApiError::invalid("artwork_ids"))?;
        if seen.insert(id.clone()) {
            ids.push(id);
        }
    }
    let add = clean_labels(&request.add, "add")?;
    let remove = clean_labels(&request.remove, "remove")?;
    if add.len() > MAX_BULK_LABELS {
        return Err(ApiError::invalid("add"));
    }
    if remove.len() > MAX_BULK_LABELS
        || remove
            .iter()
            .any(|(key, _)| add.iter().any(|(added, _)| added == key))
    {
        return Err(ApiError::invalid("remove"));
    }
    if add.is_empty() && remove.is_empty() {
        return Err(ApiError::invalid("add"));
    }

    // One transaction: every artwork gets the whole change, or none gets any of it.
    let mut tx = state.db.begin().await?;
    let all = serde_json::to_string(&ids).map_err(|err| ApiError::internal("bulk tags", err))?;
    let known: Vec<(String, bool)> = sqlx::query_as(
        "SELECT id, trashed_at IS NOT NULL FROM artwork \
         WHERE id IN (SELECT value FROM json_each(?1))",
    )
    .bind(&all)
    .fetch_all(&mut *tx)
    .await?;
    let mut result = BulkTagsResult {
        tagged: Vec::new(),
        skipped_trashed: Vec::new(),
        not_found: Vec::new(),
    };
    for id in ids {
        match known.iter().find(|(known_id, _)| *known_id == id) {
            Some((_, false)) => result.tagged.push(id),
            Some((_, true)) => result.skipped_trashed.push(id),
            None => result.not_found.push(id),
        }
    }
    let live = serde_json::to_string(&result.tagged)
        .map_err(|err| ApiError::internal("bulk tags", err))?;

    if !result.tagged.is_empty() {
        for (key, label) in &add {
            let tag_id = ensure_tag(&mut tx, key, label, &acting_profile).await?;
            // An existing link keeps its provenance. (`WHERE true` lets SQLite tell the
            // conflict clause from a join.)
            sqlx::query(
                "INSERT INTO artwork_tag (artwork_id, tag_id, source, source_profile_id, confirmed) \
                 SELECT value, ?2, 'profile', ?3, 1 FROM json_each(?1) WHERE true \
                 ON CONFLICT (artwork_id, tag_id) DO NOTHING",
            )
            .bind(&live)
            .bind(&tag_id)
            .bind(&acting_profile)
            .execute(&mut *tx)
            .await?;
        }
        for (key, _) in &remove {
            sqlx::query(
                "DELETE FROM artwork_tag \
                 WHERE tag_id = (SELECT id FROM tag WHERE label_key = ?2) \
                   AND artwork_id IN (SELECT value FROM json_each(?1))",
            )
            .bind(&live)
            .bind(key)
            .execute(&mut *tx)
            .await?;
        }
        let over: Option<i64> = sqlx::query_scalar(
            "SELECT 1 FROM artwork_tag WHERE artwork_id IN (SELECT value FROM json_each(?1)) \
             GROUP BY artwork_id HAVING COUNT(*) > ?2 LIMIT 1",
        )
        .bind(&live)
        .bind(MAX_TAGS_PER_ARTWORK as i64)
        .fetch_optional(&mut *tx)
        .await?;
        if over.is_some() {
            // Dropping the transaction undoes everything, new tags included.
            return Err(conflict("too_many_tags"));
        }
        sqlx::query(
            "UPDATE artwork \
             SET updated_by = ?2, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') \
             WHERE id IN (SELECT value FROM json_each(?1))",
        )
        .bind(&live)
        .bind(&acting_profile)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(Json(result))
}

#[utoipa::path(
    patch,
    path = "/api/tags/{id}",
    request_body = TagPatch,
    params(("id" = String, Path, description = "Tag ID")),
    responses(
        (status = 200, body = Tag),
        (status = 400, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, description = "`tag_exists`: another tag has that label", body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn update_tag(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Result<Json<TagPatch>, JsonRejection>,
) -> Result<Json<Tag>, ApiError> {
    let id = existing_tag(&state.db, &id).await?;
    let patch = json_body(body)?;

    // Nothing is written on any error.
    let mut tx = state.db.begin().await?;
    if let Some(label) = &patch.label {
        let (key, label) = clean_label(label, "label")?;
        let taken: Option<i64> =
            sqlx::query_scalar("SELECT 1 FROM tag WHERE label_key = ?1 AND id <> ?2")
                .bind(&key)
                .bind(&id)
                .fetch_optional(&mut *tx)
                .await?;
        if taken.is_some() {
            return Err(conflict("tag_exists").with_field("label"));
        }
        sqlx::query("UPDATE tag SET label = ?1, label_key = ?2 WHERE id = ?3")
            .bind(&label)
            .bind(&key)
            .bind(&id)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(color) = patch.color {
        sqlx::query("UPDATE tag SET color = ?1 WHERE id = ?2")
            .bind(color.map(TagColor::as_str))
            .bind(&id)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(cover) = &patch.cover_artwork_id {
        let cover = match cover {
            Some(text) => {
                let artwork_id = parse_id(text).ok_or(ApiError::invalid("cover_artwork_id"))?;
                let carries: Option<i64> = sqlx::query_scalar(
                    "SELECT 1 FROM artwork_tag l JOIN artwork a ON a.id = l.artwork_id \
                     WHERE l.tag_id = ?1 AND a.id = ?2 AND a.trashed_at IS NULL",
                )
                .bind(&id)
                .bind(&artwork_id)
                .fetch_optional(&mut *tx)
                .await?;
                if carries.is_none() {
                    return Err(ApiError::invalid("cover_artwork_id"));
                }
                Some(artwork_id)
            }
            None => None,
        };
        sqlx::query("UPDATE tag SET cover_artwork_id = ?1 WHERE id = ?2")
            .bind(cover)
            .bind(&id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    load_tag(&state.db, &id).await.map(Json)
}

#[utoipa::path(
    post,
    path = "/api/tags/{id}/merge",
    request_body = TagMerge,
    params(("id" = String, Path, description = "ID of the tag that goes away")),
    responses(
        (status = 200, description = "The tag that took over", body = Tag),
        (status = 400, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn merge_tag(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Result<Json<TagMerge>, JsonRejection>,
) -> Result<Json<Tag>, ApiError> {
    let from = existing_tag(&state.db, &id).await?;
    let request = json_body(body)?;
    let into = existing_tag(&state.db, &request.into)
        .await
        .map_err(|_| ApiError::invalid("into"))?;
    if into == from {
        return Err(ApiError::invalid("into"));
    }

    let mut tx = state.db.begin().await?;
    // A work that carries both keeps the link it already has to the tag that stays; the
    // others keep who tagged them and when.
    sqlx::query(
        "INSERT INTO artwork_tag \
             (artwork_id, tag_id, source, source_profile_id, confirmed, created_at) \
         SELECT artwork_id, ?2, source, source_profile_id, confirmed, created_at \
         FROM artwork_tag WHERE tag_id = ?1 \
         ON CONFLICT (artwork_id, tag_id) DO NOTHING",
    )
    .bind(&from)
    .bind(&into)
    .execute(&mut *tx)
    .await?;
    // The tag that stays takes the colour and the cover only where it has none.
    sqlx::query(
        "UPDATE tag SET \
             color = COALESCE(color, (SELECT color FROM tag WHERE id = ?1)), \
             cover_artwork_id = COALESCE( \
                 cover_artwork_id, (SELECT cover_artwork_id FROM tag WHERE id = ?1)) \
         WHERE id = ?2",
    )
    .bind(&from)
    .bind(&into)
    .execute(&mut *tx)
    .await?;
    remove_tag(&mut tx, &from).await?;
    tx.commit().await?;
    load_tag(&state.db, &into).await.map(Json)
}

#[utoipa::path(
    delete,
    path = "/api/tags/{id}",
    params(("id" = String, Path, description = "Tag ID")),
    responses(
        (status = 204, description = "The tag is gone from every work. No work was deleted"),
        (status = 404, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn delete_tag(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let id = existing_tag(&state.db, &id).await?;
    let mut tx = state.db.begin().await?;
    remove_tag(&mut tx, &id).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Deletes a tag and its links. Artworks are not touched.
async fn remove_tag(connection: &mut SqliteConnection, id: &str) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM artwork_tag WHERE tag_id = ?1")
        .bind(id)
        .execute(&mut *connection)
        .await?;
    sqlx::query("DELETE FROM tag WHERE id = ?1")
        .bind(id)
        .execute(connection)
        .await?;
    Ok(())
}
