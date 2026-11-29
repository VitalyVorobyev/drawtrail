//! Details of an artwork: title, approximate date, medium, state, where the paper is kept.

use axum::{
    Json,
    extract::{Path, State, rejection::JsonRejection},
};
use serde::Deserialize;
use utoipa::ToSchema;

use super::{
    ActingProfile,
    artworks::{ArtworkDetail, ArtworkState, load_artwork},
    clean_text, json_body, live_artwork, nullable, parse_id,
};
use crate::{
    dates::{DatePrecision, PartialDate},
    db,
    error::{ApiError, ErrorBody},
    import::Origin,
    state::AppState,
};

const MAX_TITLE_CHARS: usize = 200;
const MAX_MEDIUM_CHARS: usize = 100;
const MAX_LOCATION_CHARS: usize = 200;
/// Largest accepted paper dimension: 100 m.
const MAX_PAPER_MM: u32 = 100_000;

/// A creation date as entered: `value` shaped by `precision`, or null with `unknown`.
#[derive(Debug, Deserialize, ToSchema)]
pub struct DateInput {
    /// `YYYY`, `YYYY-MM` or `YYYY-MM-DD` according to `precision`; null or absent when unknown.
    pub value: Option<String>,
    pub precision: DatePrecision,
}

/// Fields to change; absent fields stay as they are. Nullable fields are cleared with null.
#[derive(Debug, Deserialize, ToSchema)]
pub struct ArtworkPatch {
    #[serde(default, deserialize_with = "nullable")]
    #[schema(value_type = Option<String>)]
    pub title: Option<Option<String>>,
    pub artist_id: Option<String>,
    pub origin: Option<Origin>,
    pub state: Option<ArtworkState>,
    pub created_date: Option<DateInput>,
    #[serde(default, deserialize_with = "nullable")]
    #[schema(value_type = Option<String>)]
    pub medium: Option<Option<String>>,
    /// A page of this artwork; null lets the first page be the cover.
    #[serde(default, deserialize_with = "nullable")]
    #[schema(value_type = Option<String>)]
    pub cover_page_id: Option<Option<String>>,
    /// Where the paper original is kept.
    #[serde(default, deserialize_with = "nullable")]
    #[schema(value_type = Option<String>)]
    pub physical_location: Option<Option<String>>,
    #[serde(default, deserialize_with = "nullable")]
    #[schema(value_type = Option<u32>)]
    pub physical_width_mm: Option<Option<u32>>,
    #[serde(default, deserialize_with = "nullable")]
    #[schema(value_type = Option<u32>)]
    pub physical_height_mm: Option<Option<u32>>,
}

fn paper_mm(value: Option<u32>, field: &'static str) -> Result<Option<i64>, ApiError> {
    match value {
        Some(mm) if !(1..=MAX_PAPER_MM).contains(&mm) => Err(ApiError::invalid(field)),
        other => Ok(other.map(i64::from)),
    }
}

#[utoipa::path(
    patch,
    path = "/api/artworks/{id}",
    request_body = ArtworkPatch,
    params(
        ("id" = String, Path, description = "Artwork ID"),
        ("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; recorded as `updated_by`")
    ),
    responses(
        (status = 200, body = ArtworkDetail),
        (status = 400, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn update_artwork(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    Path(id): Path<String>,
    body: Result<Json<ArtworkPatch>, JsonRejection>,
) -> Result<Json<ArtworkDetail>, ApiError> {
    let id = live_artwork(&state.db, &id).await?;
    let patch = json_body(body)?;

    // Each present field becomes one validated assignment; nothing is written on any error.
    let mut tx = state.db.begin().await?;
    if let Some(title) = &patch.title {
        let title = clean_text(title.as_deref(), MAX_TITLE_CHARS, "title")?;
        set(
            &mut tx,
            "UPDATE artwork SET title = ?1 WHERE id = ?2",
            &id,
            title,
        )
        .await?;
    }
    if let Some(medium) = &patch.medium {
        let medium = clean_text(medium.as_deref(), MAX_MEDIUM_CHARS, "medium")?;
        set(
            &mut tx,
            "UPDATE artwork SET medium = ?1 WHERE id = ?2",
            &id,
            medium,
        )
        .await?;
    }
    if let Some(location) = &patch.physical_location {
        let location = clean_text(location.as_deref(), MAX_LOCATION_CHARS, "physical_location")?;
        set(
            &mut tx,
            "UPDATE artwork SET physical_location = ?1 WHERE id = ?2",
            &id,
            location,
        )
        .await?;
    }
    if let Some(width) = patch.physical_width_mm {
        let width = paper_mm(width, "physical_width_mm")?;
        set(
            &mut tx,
            "UPDATE artwork SET physical_width_mm = ?1 WHERE id = ?2",
            &id,
            width,
        )
        .await?;
    }
    if let Some(height) = patch.physical_height_mm {
        let height = paper_mm(height, "physical_height_mm")?;
        set(
            &mut tx,
            "UPDATE artwork SET physical_height_mm = ?1 WHERE id = ?2",
            &id,
            height,
        )
        .await?;
    }
    if let Some(origin) = patch.origin {
        set(
            &mut tx,
            "UPDATE artwork SET origin = ?1 WHERE id = ?2",
            &id,
            origin.as_str(),
        )
        .await?;
    }
    if let Some(artwork_state) = patch.state {
        set(
            &mut tx,
            "UPDATE artwork SET state = ?1 WHERE id = ?2",
            &id,
            artwork_state.as_str(),
        )
        .await?;
    }
    if let Some(artist_id) = &patch.artist_id {
        let artist_id = parse_id(artist_id).ok_or(ApiError::invalid("artist_id"))?;
        if !db::profile_exists(&state.db, &artist_id).await? {
            return Err(ApiError::unknown_profile("artist_id"));
        }
        set(
            &mut tx,
            "UPDATE artwork SET artist_id = ?1 WHERE id = ?2",
            &id,
            artist_id,
        )
        .await?;
    }
    if let Some(date) = &patch.created_date {
        let date = PartialDate::new(date.value.as_deref(), date.precision)
            .map_err(|_| ApiError::invalid("created_date"))?;
        // Both columns in one statement: the table checks that they agree.
        sqlx::query(
            "UPDATE artwork SET created_date = ?1, created_date_precision = ?2 WHERE id = ?3",
        )
        .bind(&date.value)
        .bind(date.precision.as_str())
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    }
    if let Some(cover) = &patch.cover_page_id {
        let cover = match cover {
            Some(page_id) => {
                let page_id = parse_id(page_id).ok_or(ApiError::invalid("cover_page_id"))?;
                let found: Option<i64> =
                    sqlx::query_scalar("SELECT 1 FROM page WHERE id = ?1 AND artwork_id = ?2")
                        .bind(&page_id)
                        .bind(&id)
                        .fetch_optional(&mut *tx)
                        .await?;
                found.ok_or(ApiError::invalid("cover_page_id"))?;
                Some(page_id)
            }
            None => None,
        };
        set(
            &mut tx,
            "UPDATE artwork SET cover_page_id = ?1 WHERE id = ?2",
            &id,
            cover,
        )
        .await?;
    }
    db::touch_artwork(&mut tx, &id, &acting_profile).await?;
    tx.commit().await?;

    load_artwork(&state, &id, &acting_profile).await.map(Json)
}

/// Runs one `UPDATE artwork SET <column> = ?1 WHERE id = ?2`.
async fn set<'q, T>(
    tx: &mut sqlx::SqliteConnection,
    sql: &'static str,
    id: &'q str,
    value: T,
) -> Result<(), sqlx::Error>
where
    T: sqlx::Encode<'q, sqlx::Sqlite> + sqlx::Type<sqlx::Sqlite> + Send + 'q,
{
    sqlx::query(sql).bind(value).bind(id).execute(tx).await?;
    Ok(())
}
