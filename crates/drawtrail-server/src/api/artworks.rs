use axum::{
    Json,
    extract::{
        Multipart, Path, Query, State,
        multipart::{MultipartError, MultipartRejection},
        rejection::QueryRejection,
    },
    http::StatusCode,
};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use super::ActingProfile;
use crate::{
    dates::{DatePrecision, PartialDate},
    db,
    derivatives::RECIPE_VERSION,
    error::{ApiError, ErrorBody},
    import::{self, NewArtwork, Origin},
    media::{StagedFile, sniff_image_mime},
    state::AppState,
};

const DEFAULT_PAGE_SIZE: u32 = 60;
const MAX_PAGE_SIZE: u32 = 200;
const MAX_FILENAME_CHARS: usize = 255;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ArtworkState {
    InProgress,
    Finished,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum MediaRole {
    Original,
    Render,
    NativeSource,
    Timelapse,
    Audio,
}

/// The image that represents an artwork in a grid. Dimensions allow layout before loading.
#[derive(Debug, Serialize, ToSchema)]
pub struct Cover {
    pub sha256: String,
    /// Pixel size of the original after orientation; null when it could not be read.
    #[schema(required = true)]
    pub width: Option<u32>,
    #[schema(required = true)]
    pub height: Option<u32>,
    pub thumbnail_url: String,
    pub preview_url: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ArtworkSummary {
    pub id: String,
    #[schema(required = true)]
    pub title: Option<String>,
    pub artist_id: String,
    pub origin: Origin,
    pub state: ArtworkState,
    pub created_date: PartialDate,
    pub page_count: u32,
    #[schema(required = true)]
    pub cover: Option<Cover>,
    /// When the artwork entered the library. Never a creation date.
    pub created_at: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ArtworkList {
    pub items: Vec<ArtworkSummary>,
    /// Pass as `cursor` to get the next page; null on the last page.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct Asset {
    pub id: String,
    pub role: MediaRole,
    pub sha256: String,
    pub mime_type: String,
    pub size_bytes: u64,
    /// As uploaded. Metadata only.
    #[schema(required = true)]
    pub original_filename: Option<String>,
    #[schema(required = true)]
    pub width: Option<u32>,
    #[schema(required = true)]
    pub height: Option<u32>,
    pub imported_by: String,
    pub imported_at: String,
    pub original_url: String,
    /// Present for image roles.
    #[schema(required = true)]
    pub thumbnail_url: Option<String>,
    #[schema(required = true)]
    pub preview_url: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct Page {
    pub id: String,
    pub position: u32,
    #[schema(required = true)]
    pub label: Option<String>,
    /// Correction recipe (corners, quarter turns, version); null when none is set.
    #[schema(value_type = Option<Object>, required = true)]
    pub correction: Option<serde_json::Value>,
    pub assets: Vec<Asset>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ArtworkDetail {
    pub id: String,
    #[schema(required = true)]
    pub title: Option<String>,
    pub artist_id: String,
    pub origin: Origin,
    pub state: ArtworkState,
    pub created_date: PartialDate,
    #[schema(required = true)]
    pub medium: Option<String>,
    #[schema(required = true)]
    pub cover_page_id: Option<String>,
    #[schema(required = true)]
    pub physical_location: Option<String>,
    #[schema(required = true)]
    pub physical_width_mm: Option<u32>,
    #[schema(required = true)]
    pub physical_height_mm: Option<u32>,
    #[schema(required = true)]
    pub trashed_at: Option<String>,
    pub created_by: String,
    pub created_at: String,
    pub updated_at: String,
    pub pages: Vec<Page>,
    /// Assets attached to the artwork as a whole rather than to a page.
    pub assets: Vec<Asset>,
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct ListQuery {
    /// `next_cursor` of the previous page.
    pub cursor: Option<String>,
    /// Page size, 1 to 200. Default 60.
    pub limit: Option<u32>,
    /// Only works by this profile.
    pub artist: Option<String>,
}

/// Multipart form of `POST /api/artworks`.
#[derive(ToSchema)]
#[allow(dead_code)]
pub struct ArtworkUpload {
    /// Profile ID of the artist.
    artist_id: String,
    /// Defaults to `paper`.
    origin: Option<Origin>,
    /// One image file.
    #[schema(value_type = String, format = Binary)]
    file: Vec<u8>,
}

pub fn thumbnail_url(sha256: &str) -> String {
    format!("/api/media/{sha256}/thumb?v={RECIPE_VERSION}")
}

pub fn preview_url(sha256: &str) -> String {
    format!("/api/media/{sha256}/preview?v={RECIPE_VERSION}")
}

fn original_url(sha256: &str) -> String {
    format!("/api/media/{sha256}/original")
}

fn corrupt(what: &'static str) -> ApiError {
    ApiError::internal("stored value", what)
}

fn to_u32(value: Option<i64>) -> Option<u32> {
    value.and_then(|v| u32::try_from(v).ok())
}

fn parse_origin(text: &str) -> Result<Origin, ApiError> {
    Origin::parse(text).ok_or_else(|| corrupt("origin"))
}

fn parse_state(text: &str) -> Result<ArtworkState, ApiError> {
    match text {
        "in_progress" => Ok(ArtworkState::InProgress),
        "finished" => Ok(ArtworkState::Finished),
        _ => Err(corrupt("state")),
    }
}

fn parse_date(value: Option<&str>, precision: &str) -> Result<PartialDate, ApiError> {
    DatePrecision::parse(precision)
        .and_then(|precision| PartialDate::new(value, precision).ok())
        .ok_or_else(|| corrupt("created_date"))
}

fn parse_role(text: &str) -> Result<MediaRole, ApiError> {
    match text {
        "original" => Ok(MediaRole::Original),
        "render" => Ok(MediaRole::Render),
        "native_source" => Ok(MediaRole::NativeSource),
        "timelapse" => Ok(MediaRole::Timelapse),
        "audio" => Ok(MediaRole::Audio),
        _ => Err(corrupt("role")),
    }
}

/// A UUID in the canonical form used for stored IDs, or nothing.
fn parse_id(text: &str) -> Option<String> {
    Uuid::try_parse(text).ok().map(|id| id.to_string())
}

#[derive(FromRow)]
struct SummaryRow {
    id: String,
    title: Option<String>,
    artist_id: String,
    origin: String,
    state: String,
    created_date: Option<String>,
    created_date_precision: String,
    created_at: String,
    page_count: i64,
    cover_sha256: Option<String>,
    cover_width: Option<i64>,
    cover_height: Option<i64>,
}

impl SummaryRow {
    fn into_api(self) -> Result<ArtworkSummary, ApiError> {
        Ok(ArtworkSummary {
            origin: parse_origin(&self.origin)?,
            state: parse_state(&self.state)?,
            created_date: parse_date(self.created_date.as_deref(), &self.created_date_precision)?,
            page_count: u32::try_from(self.page_count).unwrap_or(0),
            cover: self.cover_sha256.map(|sha256| Cover {
                width: to_u32(self.cover_width),
                height: to_u32(self.cover_height),
                thumbnail_url: thumbnail_url(&sha256),
                preview_url: preview_url(&sha256),
                sha256,
            }),
            id: self.id,
            title: self.title,
            artist_id: self.artist_id,
            created_at: self.created_at,
        })
    }
}

/// Newest import first. IDs are UUIDv7, so ID order is import order and the ID is the cursor.
/// The cover is the first image of the cover page (or of the first page when none is chosen).
const LIST_SQL: &str = "\
SELECT a.id, a.title, a.artist_id, a.origin, a.state, a.created_date, a.created_date_precision,
       a.created_at,
       (SELECT COUNT(*) FROM page p WHERE p.artwork_id = a.id) AS page_count,
       m.sha256 AS cover_sha256, m.width AS cover_width, m.height AS cover_height
FROM artwork a
LEFT JOIN media_asset m ON m.id = (
    SELECT m2.id FROM media_asset m2
    WHERE m2.role IN ('original', 'render')
      AND m2.page_id = COALESCE(
          a.cover_page_id,
          (SELECT p.id FROM page p WHERE p.artwork_id = a.id ORDER BY p.position LIMIT 1))
    ORDER BY m2.id LIMIT 1)
WHERE a.trashed_at IS NULL
  AND (?1 IS NULL OR a.artist_id = ?1)
  AND (?2 IS NULL OR a.id < ?2)
ORDER BY a.id DESC
LIMIT ?3";

#[utoipa::path(
    get,
    path = "/api/artworks",
    params(ListQuery),
    responses((status = 200, body = ArtworkList), (status = 400, body = ErrorBody), (status = 500, body = ErrorBody))
)]
pub async fn list_artworks(
    State(state): State<AppState>,
    query: Result<Query<ListQuery>, QueryRejection>,
) -> Result<Json<ArtworkList>, ApiError> {
    let Query(query) = query.map_err(|_| ApiError::invalid("query"))?;
    let limit = query.limit.unwrap_or(DEFAULT_PAGE_SIZE);
    if !(1..=MAX_PAGE_SIZE).contains(&limit) {
        return Err(ApiError::invalid("limit"));
    }
    let cursor = match query.cursor.as_deref().filter(|c| !c.is_empty()) {
        Some(text) => Some(parse_id(text).ok_or(ApiError::invalid("cursor"))?),
        None => None,
    };
    let artist = match query.artist.as_deref().filter(|a| !a.is_empty()) {
        Some(text) => Some(parse_id(text).ok_or(ApiError::invalid("artist"))?),
        None => None,
    };

    // One extra row tells whether another page exists.
    let mut rows: Vec<SummaryRow> = sqlx::query_as(LIST_SQL)
        .bind(artist)
        .bind(cursor)
        .bind(i64::from(limit) + 1)
        .fetch_all(&state.db)
        .await?;
    let has_more = rows.len() > limit as usize;
    rows.truncate(limit as usize);
    let next_cursor = has_more
        .then(|| rows.last().map(|row| row.id.clone()))
        .flatten();
    let items = rows
        .into_iter()
        .map(SummaryRow::into_api)
        .collect::<Result<_, _>>()?;
    Ok(Json(ArtworkList { items, next_cursor }))
}

#[derive(FromRow)]
struct ArtworkRow {
    id: String,
    artist_id: String,
    title: Option<String>,
    origin: String,
    created_date: Option<String>,
    created_date_precision: String,
    medium: Option<String>,
    state: String,
    cover_page_id: Option<String>,
    physical_location: Option<String>,
    physical_width_mm: Option<i64>,
    physical_height_mm: Option<i64>,
    trashed_at: Option<String>,
    created_by: String,
    created_at: String,
    updated_at: String,
}

#[derive(FromRow)]
struct PageRow {
    id: String,
    position: i64,
    label: Option<String>,
    correction: Option<String>,
}

#[derive(FromRow)]
struct AssetRow {
    id: String,
    page_id: Option<String>,
    role: String,
    sha256: String,
    mime_type: String,
    size_bytes: i64,
    original_filename: Option<String>,
    width: Option<i64>,
    height: Option<i64>,
    imported_by: String,
    imported_at: String,
}

impl AssetRow {
    fn into_api(self) -> Result<Asset, ApiError> {
        let role = parse_role(&self.role)?;
        let is_image = matches!(role, MediaRole::Original | MediaRole::Render);
        Ok(Asset {
            role,
            size_bytes: u64::try_from(self.size_bytes).map_err(|_| corrupt("size_bytes"))?,
            width: to_u32(self.width),
            height: to_u32(self.height),
            original_url: original_url(&self.sha256),
            thumbnail_url: is_image.then(|| thumbnail_url(&self.sha256)),
            preview_url: is_image.then(|| preview_url(&self.sha256)),
            id: self.id,
            sha256: self.sha256,
            mime_type: self.mime_type,
            original_filename: self.original_filename,
            imported_by: self.imported_by,
            imported_at: self.imported_at,
        })
    }
}

async fn load_artwork(state: &AppState, id: &str) -> Result<ArtworkDetail, ApiError> {
    let artwork: ArtworkRow = sqlx::query_as(
        "SELECT id, artist_id, title, origin, created_date, created_date_precision, medium, state, \
         cover_page_id, physical_location, physical_width_mm, physical_height_mm, trashed_at, \
         created_by, created_at, updated_at FROM artwork WHERE id = ?1",
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(ApiError::not_found())?;

    let page_rows: Vec<PageRow> = sqlx::query_as(
        "SELECT id, position, label, correction FROM page WHERE artwork_id = ?1 ORDER BY position",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;
    let asset_rows: Vec<AssetRow> = sqlx::query_as(
        "SELECT id, page_id, role, sha256, mime_type, size_bytes, original_filename, width, height, \
         imported_by, imported_at FROM media_asset \
         WHERE artwork_id = ?1 OR page_id IN (SELECT id FROM page WHERE artwork_id = ?1) \
         ORDER BY id",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;

    let mut pages = page_rows
        .into_iter()
        .map(|row| {
            let correction = match row.correction.as_deref() {
                Some(json) => Some(serde_json::from_str(json).map_err(|_| corrupt("correction"))?),
                None => None,
            };
            Ok(Page {
                id: row.id,
                position: u32::try_from(row.position).map_err(|_| corrupt("position"))?,
                label: row.label,
                correction,
                assets: Vec::new(),
            })
        })
        .collect::<Result<Vec<Page>, ApiError>>()?;
    let mut assets = Vec::new();
    for row in asset_rows {
        let page = row
            .page_id
            .as_deref()
            .and_then(|page_id| pages.iter_mut().find(|page| page.id == page_id));
        match page {
            Some(page) => page.assets.push(row.into_api()?),
            None => assets.push(row.into_api()?),
        }
    }

    Ok(ArtworkDetail {
        origin: parse_origin(&artwork.origin)?,
        state: parse_state(&artwork.state)?,
        created_date: parse_date(
            artwork.created_date.as_deref(),
            &artwork.created_date_precision,
        )?,
        id: artwork.id,
        title: artwork.title,
        artist_id: artwork.artist_id,
        medium: artwork.medium,
        cover_page_id: artwork.cover_page_id,
        physical_location: artwork.physical_location,
        physical_width_mm: to_u32(artwork.physical_width_mm),
        physical_height_mm: to_u32(artwork.physical_height_mm),
        trashed_at: artwork.trashed_at,
        created_by: artwork.created_by,
        created_at: artwork.created_at,
        updated_at: artwork.updated_at,
        pages,
        assets,
    })
}

#[utoipa::path(
    get,
    path = "/api/artworks/{id}",
    params(("id" = String, Path, description = "Artwork ID")),
    responses((status = 200, body = ArtworkDetail), (status = 404, body = ErrorBody), (status = 500, body = ErrorBody))
)]
pub async fn get_artwork(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<ArtworkDetail>, ApiError> {
    let id = parse_id(&id).ok_or(ApiError::not_found())?;
    load_artwork(&state, &id).await.map(Json)
}

fn multipart_error(err: &MultipartError) -> ApiError {
    if err.status() == StatusCode::PAYLOAD_TOO_LARGE {
        ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large")
    } else {
        ApiError::invalid("body")
    }
}

#[utoipa::path(
    post,
    path = "/api/artworks",
    request_body(content = ArtworkUpload, content_type = "multipart/form-data"),
    params(("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; defaults to the first profile")),
    responses(
        (status = 201, body = ArtworkDetail),
        (status = 400, body = ErrorBody),
        (status = 413, body = ErrorBody),
        (status = 415, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn create_artwork(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    multipart: Result<Multipart, MultipartRejection>,
) -> Result<(StatusCode, Json<ArtworkDetail>), ApiError> {
    let mut multipart = multipart.map_err(|_| ApiError::invalid("body"))?;
    let mut artist_id: Option<String> = None;
    let mut origin: Option<String> = None;
    let mut file: Option<(StagedFile, Option<String>)> = None;

    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|e| multipart_error(&e))?
    {
        match field.name() {
            Some("artist_id") => {
                artist_id = Some(field.text().await.map_err(|e| multipart_error(&e))?);
            }
            Some("origin") => {
                origin = Some(field.text().await.map_err(|e| multipart_error(&e))?);
            }
            Some("file") => {
                if file.is_some() {
                    return Err(ApiError::invalid("file"));
                }
                let filename = field
                    .file_name()
                    .filter(|name| !name.is_empty())
                    .map(|name| name.chars().take(MAX_FILENAME_CHARS).collect::<String>());
                // Streamed to staging chunk by chunk; an error drops (and removes) the partial file.
                let mut writer = state.media.begin().await?;
                while let Some(chunk) = field.chunk().await.map_err(|e| multipart_error(&e))? {
                    writer.write(&chunk).await?;
                }
                file = Some((writer.finish().await?, filename));
            }
            _ => {}
        }
    }

    let (staged, original_filename) = file.ok_or(ApiError::invalid("file"))?;
    let artist_id = artist_id
        .as_deref()
        .and_then(parse_id)
        .ok_or(ApiError::invalid("artist_id"))?;
    let origin = match origin.as_deref() {
        None | Some("") => Origin::Paper,
        Some(text) => Origin::parse(text).ok_or(ApiError::invalid("origin"))?,
    };
    if staged.size == 0 {
        return Err(ApiError::invalid("file"));
    }
    let mime_type = sniff_image_mime(&staged.head).ok_or(
        ApiError::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, "unsupported_media_type")
            .with_field("file"),
    )?;
    if !db::profile_exists(&state.db, &artist_id).await? {
        return Err(ApiError::unknown_profile("artist_id"));
    }

    let artwork_id = import::create_artwork(
        &state,
        staged,
        NewArtwork {
            artist_id,
            origin,
            acting_profile,
            original_filename,
            mime_type,
        },
    )
    .await?;
    Ok((
        StatusCode::CREATED,
        Json(load_artwork(&state, &artwork_id).await?),
    ))
}
