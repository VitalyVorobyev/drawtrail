//! Artworks as the API shows them: the wall (list) and one work with everything attached.

use std::collections::BTreeMap;

use axum::{
    Extension, Json,
    extract::{Path, Query, State, rejection::QueryRejection},
};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use utoipa::{IntoParams, ToSchema};

use super::{
    ActingProfile, existing_artwork, parse_id,
    stories::{self, Comment, Story},
    tags::{self, ArtworkTag, TagColor},
};
use crate::{
    access::CallerKind,
    correction::Correction,
    dates::{DatePrecision, PartialDate},
    derivatives::RECIPE_VERSION,
    error::{ApiError, ErrorBody},
    import::Origin,
    state::AppState,
};

const DEFAULT_PAGE_SIZE: u32 = 60;
const MAX_PAGE_SIZE: u32 = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ArtworkState {
    InProgress,
    Finished,
}

impl ArtworkState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::InProgress => "in_progress",
            Self::Finished => "finished",
        }
    }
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
    /// The page the cover shows.
    pub page_id: String,
    /// Hash of the imported file.
    pub sha256: String,
    /// Pixel size of the picture the URLs show: the corrected one when the page has a
    /// correction recipe, else the original after orientation. Null when it could not be read.
    #[schema(required = true)]
    pub width: Option<u32>,
    #[schema(required = true)]
    pub height: Option<u32>,
    /// Corrected when the page has a recipe. Changes whenever the recipe changes.
    pub thumbnail_url: String,
    pub preview_url: String,
}

/// The tag a row of a grouped list stands under.
#[derive(Debug, Serialize, ToSchema)]
pub struct GroupTag {
    pub id: String,
    pub label: String,
    #[schema(required = true)]
    pub color: Option<TagColor>,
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
    /// Whether the acting profile marked it as a favourite.
    pub is_favorite: bool,
    /// IDs of the tags the artwork carries.
    pub tag_ids: Vec<String>,
    /// When the artwork entered the library. Never a creation date.
    pub created_at: String,
    /// Set while the artwork is in the trash.
    #[schema(required = true)]
    pub trashed_at: Option<String>,
    /// With `group=tag`: the tag this row stands under; null in the group of works without
    /// tags. Always null in a list that is not grouped.
    #[schema(required = true)]
    pub group_tag: Option<GroupTag>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ArtworkList {
    pub items: Vec<ArtworkSummary>,
    /// Pass as `cursor` (with the same `sort` and filters) to get the next page; null on the
    /// last page.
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
    /// Pixel size of the imported image after orientation, before any correction.
    #[schema(required = true)]
    pub width: Option<u32>,
    #[schema(required = true)]
    pub height: Option<u32>,
    pub imported_by: String,
    pub imported_at: String,
    /// The imported bytes, untouched.
    pub original_url: String,
    /// Present for image roles. Always the image as imported, never the corrected one.
    #[schema(required = true)]
    pub thumbnail_url: Option<String>,
    #[schema(required = true)]
    pub preview_url: Option<String>,
    /// Other artworks (outside the trash) that use the same bytes. Flagged for review; never merged.
    pub duplicate_of: Vec<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct Page {
    pub id: String,
    pub position: u32,
    #[schema(required = true)]
    pub label: Option<String>,
    /// Correction recipe; null when none is set.
    #[schema(required = true)]
    pub correction: Option<Correction>,
    /// Pixel size of the page as shown: corrected when a recipe is set.
    #[schema(required = true)]
    pub width: Option<u32>,
    #[schema(required = true)]
    pub height: Option<u32>,
    /// The page as shown: corrected when a recipe is set. The URL changes with the recipe.
    #[schema(required = true)]
    pub thumbnail_url: Option<String>,
    #[schema(required = true)]
    pub preview_url: Option<String>,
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
    /// Who last changed the artwork or its pages; null until someone does.
    #[schema(required = true)]
    pub updated_by: Option<String>,
    pub updated_at: String,
    /// Whether the acting profile marked it as a favourite.
    pub is_favorite: bool,
    pub tags: Vec<ArtworkTag>,
    /// The artist's own words. Never mixed with comments.
    #[schema(required = true)]
    pub story: Option<Story>,
    /// Remarks by any profile, oldest first.
    pub comments: Vec<Comment>,
    pub pages: Vec<Page>,
    /// Assets attached to the artwork as a whole rather than to a page.
    pub assets: Vec<Asset>,
    /// Other artworks (outside the trash) that share a file with this one.
    pub duplicate_of: Vec<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ArtworkSort {
    /// Newest import first.
    #[default]
    Imported,
    /// Latest creation date first, by the earliest day each approximate date allows. Works
    /// with an unknown date come last, as a group, newest import first.
    Created,
}

/// How a list is cut into groups.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ArtworkGroup {
    /// One group per tag, by label; a work appears once under each of its tags. Works
    /// without tags come last, as a group. Within a group the order is `sort`.
    Tag,
}

/// The query of the list. Read by hand in [`ListQuery::parse`], because `tag` repeats.
#[derive(Debug, Default, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct ListQuery {
    /// `next_cursor` of the previous page.
    pub cursor: Option<String>,
    /// Page size, 1 to 200. Default 60.
    pub limit: Option<u32>,
    /// Only works by this profile.
    pub artist: Option<String>,
    /// Default `imported`.
    #[param(inline)]
    pub sort: Option<ArtworkSort>,
    /// `true`: only favourites of the acting profile.
    pub favorite: Option<bool>,
    /// Only works with this tag label (case-insensitive). Repeat it (`tag=a&tag=b`) for works
    /// that carry every one of the tags.
    pub tag: Option<Vec<String>>,
    /// `true`: only works without any tag.
    pub untagged: Option<bool>,
    /// `tag`: rows come grouped by tag, each with its `group_tag`.
    #[param(inline)]
    pub group: Option<ArtworkGroup>,
}

/// Most tags one request may filter by.
const MAX_FILTER_TAGS: usize = 20;

impl ListQuery {
    /// Reads the decoded pairs of a query string. Unknown names are ignored; a value that
    /// does not fit its name is an error.
    fn parse(pairs: Vec<(String, String)>) -> Option<Self> {
        fn word<T: serde::de::DeserializeOwned>(text: String) -> Option<T> {
            serde_json::from_value(serde_json::Value::String(text)).ok()
        }
        let mut query = Self::default();
        for (name, value) in pairs {
            match name.as_str() {
                "cursor" => query.cursor = Some(value),
                "limit" => query.limit = Some(value.parse().ok()?),
                "artist" => query.artist = Some(value),
                "sort" => query.sort = Some(word(value)?),
                "favorite" => query.favorite = Some(value.parse().ok()?),
                "tag" => query.tag.get_or_insert_default().push(value),
                "untagged" => query.untagged = Some(value.parse().ok()?),
                "group" => query.group = Some(word(value)?),
                _ => {}
            }
        }
        Some(query)
    }
}

pub(crate) fn thumbnail_url(sha256: &str) -> String {
    format!("/api/media/{sha256}/thumb?v={RECIPE_VERSION}")
}

pub(crate) fn preview_url(sha256: &str) -> String {
    format!("/api/media/{sha256}/preview?v={RECIPE_VERSION}")
}

fn original_url(sha256: &str) -> String {
    format!("/api/media/{sha256}/original")
}

pub(crate) fn corrupt(what: &'static str) -> ApiError {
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

pub(crate) fn parse_correction(json: Option<&str>) -> Result<Option<Correction>, ApiError> {
    json.map(|json| Correction::from_json(json).ok_or_else(|| corrupt("correction")))
        .transpose()
}

/// A page's picture as it is shown: size and URLs of the corrected image when the page has a
/// recipe, of the imported image otherwise.
struct Shown {
    width: Option<u32>,
    height: Option<u32>,
    thumbnail_url: String,
    preview_url: String,
}

impl Shown {
    fn new(
        page_id: &str,
        sha256: &str,
        size: (Option<u32>, Option<u32>),
        correction: Option<&Correction>,
    ) -> Self {
        match correction {
            Some(correction) => {
                let (width, height) = correction.size();
                let key = correction.key();
                Self {
                    width: Some(width),
                    height: Some(height),
                    thumbnail_url: format!("/api/pages/{page_id}/thumb?c={key}"),
                    preview_url: format!("/api/pages/{page_id}/preview?c={key}"),
                }
            }
            None => Self {
                width: size.0,
                height: size.1,
                thumbnail_url: thumbnail_url(sha256),
                preview_url: preview_url(sha256),
            },
        }
    }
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
    trashed_at: Option<String>,
    page_count: i64,
    is_favorite: bool,
    tag_ids: String,
    cover_page_id: Option<String>,
    cover_correction: Option<String>,
    cover_sha256: Option<String>,
    cover_width: Option<i64>,
    cover_height: Option<i64>,
    group_tag_id: Option<String>,
    group_tag_label: Option<String>,
    group_tag_color: Option<String>,
    group_tag_key: Option<String>,
}

/// The cover of an artwork from the columns the list statements select for it.
pub(crate) fn cover_from_columns(
    page_id: Option<String>,
    sha256: Option<String>,
    correction: Option<&str>,
    size: (Option<i64>, Option<i64>),
) -> Result<Option<Cover>, ApiError> {
    let (Some(page_id), Some(sha256)) = (page_id, sha256) else {
        return Ok(None);
    };
    let correction = parse_correction(correction)?;
    let size = (to_u32(size.0), to_u32(size.1));
    let shown = Shown::new(&page_id, &sha256, size, correction.as_ref());
    Ok(Some(Cover {
        page_id,
        sha256,
        width: shown.width,
        height: shown.height,
        thumbnail_url: shown.thumbnail_url,
        preview_url: shown.preview_url,
    }))
}

impl SummaryRow {
    fn into_api(self) -> Result<ArtworkSummary, ApiError> {
        let cover = cover_from_columns(
            self.cover_page_id,
            self.cover_sha256,
            self.cover_correction.as_deref(),
            (self.cover_width, self.cover_height),
        )?;
        let group_tag = match (self.group_tag_id, self.group_tag_label) {
            (Some(id), Some(label)) => Some(GroupTag {
                id,
                label,
                color: self.group_tag_color.as_deref().and_then(TagColor::parse),
            }),
            _ => None,
        };
        Ok(ArtworkSummary {
            group_tag,
            origin: parse_origin(&self.origin)?,
            state: parse_state(&self.state)?,
            created_date: parse_date(self.created_date.as_deref(), &self.created_date_precision)?,
            page_count: u32::try_from(self.page_count).unwrap_or(0),
            cover,
            is_favorite: self.is_favorite,
            tag_ids: serde_json::from_str(&self.tag_ids).map_err(|_| corrupt("tag_ids"))?,
            id: self.id,
            title: self.title,
            artist_id: self.artist_id,
            created_at: self.created_at,
            trashed_at: self.trashed_at,
        })
    }
}

/// The earliest day a stored partial date allows, as sortable text; NULL when unknown (ADR 0009).
macro_rules! sort_date {
    () => {
        "(CASE a.created_date_precision \
          WHEN 'year' THEN a.created_date || '-01-01' \
          WHEN 'month' THEN a.created_date || '-01' \
          ELSE a.created_date END)"
    };
}

/// Word that stands for "no date" in a cursor of the `created` sort.
const CURSOR_UNKNOWN: &str = "unknown";

/// Where a page of results starts: after the last row of the previous page.
#[derive(Debug, PartialEq, Eq)]
enum Cursor {
    Start,
    /// `imported`: IDs are UUIDv7, so ID order is import order and the ID is the cursor.
    AfterId(String),
    /// `created`: the last row's sort date (none for an unknown date) and ID.
    AfterDate(Option<String>, String),
}

impl Cursor {
    fn parse(text: Option<&str>, sort: ArtworkSort) -> Option<Self> {
        let Some(text) = text.filter(|text| !text.is_empty()) else {
            return Some(Self::Start);
        };
        match sort {
            ArtworkSort::Imported => parse_id(text).map(Self::AfterId),
            ArtworkSort::Created => {
                let (date, id) = text.split_once('_')?;
                let id = parse_id(id)?;
                if date == CURSOR_UNKNOWN {
                    return Some(Self::AfterDate(None, id));
                }
                PartialDate::new(Some(date), DatePrecision::Day).ok()?;
                Some(Self::AfterDate(Some(date.to_owned()), id))
            }
        }
    }

    /// The cursor that continues after `row`.
    fn after(row: &ArtworkSummary, sort: ArtworkSort) -> String {
        match sort {
            ArtworkSort::Imported => row.id.clone(),
            ArtworkSort::Created => match row.created_date.earliest() {
                Some((year, month, day)) => {
                    format!("{year:04}-{month:02}-{day:02}_{}", row.id)
                }
                None => format!("{CURSOR_UNKNOWN}_{}", row.id),
            },
        }
    }
}

/// What a list request selects.
pub(crate) struct Selection {
    pub acting_profile: String,
    pub trashed: bool,
    pub artist: Option<String>,
    pub favorites_only: bool,
    /// Tag keys (see `tags::label_key`), without repeats: a work must carry every one.
    pub tag_keys: Vec<String>,
    /// Only works without any tag.
    pub untagged: bool,
    /// One row per (tag, work), by tag; works without tags last.
    pub group_by_tag: bool,
    pub sort: ArtworkSort,
    pub cursor: Option<String>,
    pub limit: Option<u32>,
}

/// The list statement for one sort order, plain or grouped by tag. Statements are literals,
/// so the four variants are put together at compile time.
///
/// The cover is the first image of the cover page (or of the first page when none is chosen).
/// Parameters: ?1 acting profile, ?2 trashed, ?3 artist, ?4 favourites only, ?5 the tag keys
/// as a JSON array (NULL for no tag filter), ?6 how many keys, ?7 untagged only, ?8 limit,
/// then the cursor: ?9 its ID, ?10 its date, ?11 its group's tag key.
macro_rules! list_sql {
    ($group_columns:expr, $group_join:expr, $after_cursor:expr, $order:expr) => {
        concat!(
            "SELECT a.id, a.title, a.artist_id, a.origin, a.state, a.created_date, \
                    a.created_date_precision, a.created_at, a.trashed_at, \
                    (SELECT COUNT(*) FROM page p WHERE p.artwork_id = a.id) AS page_count, \
                    EXISTS (SELECT 1 FROM favorite f \
                            WHERE f.artwork_id = a.id AND f.profile_id = ?1) AS is_favorite, \
                    (SELECT json_group_array(l.tag_id) FROM artwork_tag l \
                     WHERE l.artwork_id = a.id) AS tag_ids, \
                    cp.id AS cover_page_id, cp.correction AS cover_correction, \
                    m.sha256 AS cover_sha256, m.width AS cover_width, m.height AS cover_height, ",
            $group_columns,
            " FROM artwork a ",
            $group_join,
            " LEFT JOIN page cp ON cp.id = COALESCE( \
                 a.cover_page_id, \
                 (SELECT p.id FROM page p WHERE p.artwork_id = a.id ORDER BY p.position LIMIT 1)) \
             LEFT JOIN media_asset m ON m.id = ( \
                 SELECT m2.id FROM media_asset m2 \
                 WHERE m2.role IN ('original', 'render') AND m2.page_id = cp.id \
                 ORDER BY m2.id LIMIT 1) \
             WHERE (a.trashed_at IS NOT NULL) = ?2 \
               AND (?3 IS NULL OR a.artist_id = ?3) \
               AND (?4 = 0 OR EXISTS (SELECT 1 FROM favorite f \
                                      WHERE f.artwork_id = a.id AND f.profile_id = ?1)) \
               AND (?5 IS NULL OR ( \
                   SELECT COUNT(*) FROM artwork_tag l JOIN tag t ON t.id = l.tag_id \
                   WHERE l.artwork_id = a.id \
                     AND t.label_key IN (SELECT value FROM json_each(?5))) = ?6) \
               AND (?7 = 0 OR NOT EXISTS ( \
                   SELECT 1 FROM artwork_tag l WHERE l.artwork_id = a.id)) \
               AND ",
            $after_cursor,
            " ORDER BY ",
            $order,
            " LIMIT ?8"
        )
    };
}

/// Where a row stands after the cursor within one sort order.
macro_rules! after_import {
    () => {
        "(?9 IS NULL OR a.id < ?9)"
    };
}

/// ?10 is NULL when the cursor is inside the undated group.
macro_rules! after_creation {
    () => {
        concat!(
            "(?9 IS NULL OR CASE WHEN ?10 IS NULL THEN ",
            sort_date!(),
            " IS NULL AND a.id < ?9 ELSE ",
            sort_date!(),
            " IS NULL OR ",
            sort_date!(),
            " < ?10 OR (",
            sort_date!(),
            " = ?10 AND a.id < ?9) END)"
        )
    };
}

macro_rules! order_import {
    () => {
        "a.id DESC"
    };
}

/// Dated works first, latest date first; works without a date follow as their own group.
macro_rules! order_creation {
    () => {
        concat!(sort_date!(), " IS NULL, ", sort_date!(), " DESC, a.id DESC")
    };
}

/// A plain list: one row per work, no group.
macro_rules! plain_sql {
    ($after_cursor:expr, $order:expr) => {
        list_sql!(
            "NULL AS group_tag_id, NULL AS group_tag_label, NULL AS group_tag_color, \
             NULL AS group_tag_key",
            "",
            $after_cursor,
            $order
        )
    };
}

/// Grouped by tag: one row per (tag, work), tags by key, the works without tags last. The
/// cursor continues inside its group (?11, NULL in the group without tags) and then into
/// the groups after it.
macro_rules! grouped_sql {
    ($after_cursor:expr, $order:expr) => {
        list_sql!(
            "gt.id AS group_tag_id, gt.label AS group_tag_label, gt.color AS group_tag_color, \
             gt.label_key AS group_tag_key",
            "LEFT JOIN artwork_tag gl ON gl.artwork_id = a.id \
             LEFT JOIN tag gt ON gt.id = gl.tag_id",
            concat!(
                "(?9 IS NULL OR CASE WHEN ?11 IS NULL THEN gt.label_key IS NULL AND ",
                $after_cursor,
                " ELSE gt.label_key IS NULL OR gt.label_key > ?11 OR (gt.label_key = ?11 AND ",
                $after_cursor,
                ") END)"
            ),
            concat!("gt.label_key IS NULL, gt.label_key, ", $order)
        )
    };
}

const LIST_BY_IMPORT: &str = plain_sql!(after_import!(), order_import!());
const LIST_BY_CREATION: &str = plain_sql!(after_creation!(), order_creation!());
const GROUPED_BY_IMPORT: &str = grouped_sql!(after_import!(), order_import!());
const GROUPED_BY_CREATION: &str = grouped_sql!(after_creation!(), order_creation!());

/// Separates the cursor within a group from the group's tag key, in a grouped list. Neither
/// an ID nor a date contains it; the key, which comes last, may.
const CURSOR_GROUP_MARK: char = '~';

pub(crate) async fn select_artworks(
    state: &AppState,
    selection: Selection,
) -> Result<ArtworkList, ApiError> {
    let limit = selection.limit.unwrap_or(DEFAULT_PAGE_SIZE);
    if !(1..=MAX_PAGE_SIZE).contains(&limit) {
        return Err(ApiError::invalid("limit"));
    }
    let sort = selection.sort;
    let grouped = selection.group_by_tag;
    // In a grouped list the cursor also names the group it stopped in: `<cursor>~<tag key>`,
    // or the bare cursor inside the group of works without tags.
    let (cursor_text, cursor_group) = match selection.cursor.as_deref() {
        Some(text) if grouped => match text.split_once(CURSOR_GROUP_MARK) {
            Some((within, key)) => (Some(within), Some(key.to_owned())),
            None => (Some(text), None),
        },
        other => (other, None),
    };
    let cursor = Cursor::parse(cursor_text, sort).ok_or(ApiError::invalid("cursor"))?;

    let sql = match (sort, grouped) {
        (ArtworkSort::Imported, false) => LIST_BY_IMPORT,
        (ArtworkSort::Created, false) => LIST_BY_CREATION,
        (ArtworkSort::Imported, true) => GROUPED_BY_IMPORT,
        (ArtworkSort::Created, true) => GROUPED_BY_CREATION,
    };
    let tag_keys = (!selection.tag_keys.is_empty())
        .then(|| serde_json::to_string(&selection.tag_keys))
        .transpose()
        .map_err(|err| ApiError::internal("tag filter", err))?;
    // One extra row tells whether another page exists.
    let query = sqlx::query_as(sql)
        .bind(&selection.acting_profile)
        .bind(selection.trashed)
        .bind(&selection.artist)
        .bind(selection.favorites_only)
        .bind(tag_keys)
        .bind(i64::try_from(selection.tag_keys.len()).unwrap_or(i64::MAX))
        .bind(selection.untagged)
        .bind(i64::from(limit) + 1);
    let (cursor_id, cursor_date) = match cursor {
        Cursor::Start => (None, None),
        Cursor::AfterId(id) => (Some(id), None),
        Cursor::AfterDate(date, id) => (Some(id), date),
    };
    // Each statement is given exactly the parameters it names.
    let query = query.bind(cursor_id);
    let query = match (sort, grouped) {
        (ArtworkSort::Imported, false) => query,
        (ArtworkSort::Created, false) => query.bind(cursor_date),
        (_, true) => query.bind(cursor_date).bind(cursor_group),
    };
    let mut rows: Vec<SummaryRow> = query.fetch_all(&state.db).await?;

    let has_more = rows.len() > limit as usize;
    rows.truncate(limit as usize);
    let last_group = rows.last().and_then(|row| row.group_tag_key.clone());
    let items = rows
        .into_iter()
        .map(SummaryRow::into_api)
        .collect::<Result<Vec<_>, _>>()?;
    let next_cursor = has_more
        .then(|| items.last().map(|row| Cursor::after(row, sort)))
        .flatten()
        .map(|within| match last_group {
            Some(key) if grouped => format!("{within}{CURSOR_GROUP_MARK}{key}"),
            _ => within,
        });
    Ok(ArtworkList { items, next_cursor })
}

#[utoipa::path(
    get,
    path = "/api/artworks",
    params(
        ListQuery,
        ("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; defaults to the first profile")
    ),
    responses((status = 200, body = ArtworkList), (status = 400, body = ErrorBody), (status = 500, body = ErrorBody))
)]
pub async fn list_artworks(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    query: Result<Query<Vec<(String, String)>>, QueryRejection>,
) -> Result<Json<ArtworkList>, ApiError> {
    let query = query
        .ok()
        .and_then(|Query(pairs)| ListQuery::parse(pairs))
        .ok_or(ApiError::invalid("query"))?;
    let artist = match query.artist.as_deref().filter(|a| !a.is_empty()) {
        Some(text) => Some(parse_id(text).ok_or(ApiError::invalid("artist"))?),
        None => None,
    };
    // An empty `tag=` filters nothing; a repeated tag counts once.
    let mut tag_keys: Vec<String> = Vec::new();
    for label in query.tag.iter().flatten() {
        let key = tags::label_key(label);
        if !key.is_empty() && !tag_keys.contains(&key) {
            tag_keys.push(key);
        }
    }
    if tag_keys.len() > MAX_FILTER_TAGS {
        return Err(ApiError::invalid("tag"));
    }
    let selection = Selection {
        acting_profile,
        trashed: false,
        artist,
        favorites_only: query.favorite.unwrap_or(false),
        tag_keys,
        untagged: query.untagged.unwrap_or(false),
        group_by_tag: query.group == Some(ArtworkGroup::Tag),
        sort: query.sort.unwrap_or_default(),
        cursor: query.cursor,
        limit: query.limit,
    };
    select_artworks(&state, selection).await.map(Json)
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
    updated_by: Option<String>,
    updated_at: String,
    is_favorite: bool,
}

#[derive(FromRow)]
struct PageRow {
    id: String,
    position: i64,
    label: Option<String>,
    correction: Option<String>,
}

#[derive(FromRow)]
pub(crate) struct AssetRow {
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
    pub(crate) fn into_api(self, duplicate_of: Vec<String>) -> Result<Asset, ApiError> {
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
            duplicate_of,
            id: self.id,
            sha256: self.sha256,
            mime_type: self.mime_type,
            original_filename: self.original_filename,
            imported_by: self.imported_by,
            imported_at: self.imported_at,
        })
    }
}

/// For each file of an artwork, the other artworks outside the trash that use the same bytes.
async fn duplicates(
    state: &AppState,
    artwork_id: &str,
) -> Result<BTreeMap<String, Vec<String>>, ApiError> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT DISTINCT m.sha256, other.id \
         FROM media_asset m \
         JOIN media_asset o ON o.sha256 = m.sha256 AND o.id <> m.id \
         LEFT JOIN page op ON op.id = o.page_id \
         JOIN artwork other ON other.id = COALESCE(o.artwork_id, op.artwork_id) \
         WHERE (m.artwork_id = ?1 OR m.page_id IN (SELECT id FROM page WHERE artwork_id = ?1)) \
           AND other.id <> ?1 AND other.trashed_at IS NULL \
         ORDER BY other.id",
    )
    .bind(artwork_id)
    .fetch_all(&state.db)
    .await?;
    let mut by_hash: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (sha256, other) in rows {
        by_hash.entry(sha256).or_default().push(other);
    }
    Ok(by_hash)
}

/// One artwork with everything attached, as the acting profile sees it.
pub(crate) async fn load_artwork(
    state: &AppState,
    id: &str,
    acting_profile: &str,
) -> Result<ArtworkDetail, ApiError> {
    let artwork: ArtworkRow = sqlx::query_as(
        "SELECT id, artist_id, title, origin, created_date, created_date_precision, medium, state, \
         cover_page_id, physical_location, physical_width_mm, physical_height_mm, trashed_at, \
         created_by, created_at, updated_by, updated_at, \
         EXISTS (SELECT 1 FROM favorite f WHERE f.artwork_id = artwork.id AND f.profile_id = ?2) \
             AS is_favorite \
         FROM artwork WHERE id = ?1",
    )
    .bind(id)
    .bind(acting_profile)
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
    let duplicates = duplicates(state, id).await?;

    let mut pages = page_rows
        .into_iter()
        .map(|row| {
            Ok(Page {
                correction: parse_correction(row.correction.as_deref())?,
                id: row.id,
                position: u32::try_from(row.position).map_err(|_| corrupt("position"))?,
                label: row.label,
                width: None,
                height: None,
                thumbnail_url: None,
                preview_url: None,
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
        let duplicate_of = duplicates.get(&row.sha256).cloned().unwrap_or_default();
        match page {
            Some(page) => page.assets.push(row.into_api(duplicate_of)?),
            None => assets.push(row.into_api(duplicate_of)?),
        }
    }
    for page in &mut pages {
        // Page assets are images; the first one is the page's picture.
        if let Some(image) = page.assets.first() {
            let size = (image.width, image.height);
            let shown = Shown::new(&page.id, &image.sha256, size, page.correction.as_ref());
            page.width = shown.width;
            page.height = shown.height;
            page.thumbnail_url = Some(shown.thumbnail_url);
            page.preview_url = Some(shown.preview_url);
        }
    }
    let mut duplicate_of: Vec<String> = duplicates.into_values().flatten().collect();
    duplicate_of.sort();
    duplicate_of.dedup();

    Ok(ArtworkDetail {
        origin: parse_origin(&artwork.origin)?,
        state: parse_state(&artwork.state)?,
        created_date: parse_date(
            artwork.created_date.as_deref(),
            &artwork.created_date_precision,
        )?,
        tags: tags::load_artwork_tags(&state.db, id).await?,
        story: stories::load_story(&state.db, id).await?,
        comments: stories::load_comments(&state.db, id).await?,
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
        updated_by: artwork.updated_by,
        updated_at: artwork.updated_at,
        is_favorite: artwork.is_favorite,
        pages,
        assets,
        duplicate_of,
    })
}

#[utoipa::path(
    get,
    path = "/api/artworks/{id}",
    params(
        ("id" = String, Path, description = "Artwork ID"),
        ("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; defaults to the first profile")
    ),
    responses((status = 200, body = ArtworkDetail), (status = 404, body = ErrorBody), (status = 500, body = ErrorBody))
)]
pub async fn get_artwork(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    caller: Option<Extension<CallerKind>>,
    Path(id): Path<String>,
) -> Result<Json<ArtworkDetail>, ApiError> {
    let caller = caller.map_or(CallerKind::Writer, |Extension(kind)| kind);
    // Works in the trash remain visible to writers (for recognition and restore), not to
    // read-only visitors.
    let (id, trashed) = existing_artwork(&state.db, &id).await?;
    if trashed && !caller.can_see_trashed() {
        return Err(ApiError::not_found());
    }
    load_artwork(&state, &id, &acting_profile).await.map(Json)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0190a000-0000-7000-8000-000000000000";

    #[test]
    fn cursors_belong_to_their_sort() {
        let parse = |text: &str, sort| Cursor::parse(Some(text), sort);
        assert_eq!(
            Cursor::parse(None, ArtworkSort::Created),
            Some(Cursor::Start)
        );
        assert_eq!(
            parse(ID, ArtworkSort::Imported),
            Some(Cursor::AfterId(ID.to_owned()))
        );
        assert_eq!(
            parse(&format!("2024-07-01_{ID}"), ArtworkSort::Created),
            Some(Cursor::AfterDate(
                Some("2024-07-01".to_owned()),
                ID.to_owned()
            ))
        );
        assert_eq!(
            parse(&format!("unknown_{ID}"), ArtworkSort::Created),
            Some(Cursor::AfterDate(None, ID.to_owned()))
        );
        for bad in [
            ID.to_owned(),
            format!("2024-07_{ID}"),
            "2024-07-01_x".to_owned(),
        ] {
            assert_eq!(parse(&bad, ArtworkSort::Created), None, "{bad}");
        }
        assert_eq!(parse(&format!("unknown_{ID}"), ArtworkSort::Imported), None);
    }
}
