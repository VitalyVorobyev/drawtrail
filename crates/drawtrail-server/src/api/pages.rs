//! Pages of an artwork: order, label, removal, the correction recipe and the page as shown.

use axum::{
    Extension, Json,
    extract::{Path, Query, State, rejection::JsonRejection},
    http::StatusCode,
    response::Response,
};
use serde::Deserialize;
use sqlx::SqlitePool;
use utoipa::ToSchema;

use super::{
    ActingProfile,
    artworks::{ArtworkDetail, load_artwork, parse_correction},
    clean_text, conflict, json_body, live_artwork, media, nullable, parse_id,
};
use crate::{
    access::CallerKind,
    correction::{Correction, InvalidCorrection, ToneCurves},
    db,
    derivatives::Variant,
    error::{ApiError, ErrorBody},
    state::AppState,
};

const MAX_LABEL_CHARS: usize = 100;

#[derive(Debug, Deserialize, ToSchema)]
pub struct PageOrder {
    /// Every page of the artwork exactly once, in the new order.
    pub page_ids: Vec<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PagePatch {
    /// Null clears the label.
    #[serde(default, deserialize_with = "nullable")]
    #[schema(value_type = Option<String>)]
    pub label: Option<Option<String>>,
}

/// A correction recipe as sent by the editor.
#[derive(Debug, Deserialize, ToSchema)]
pub struct CorrectionInput {
    /// The sheet's corners as `[x, y]` in pixels of the imported image after orientation
    /// (the asset's `width` and `height`), in the order top-left, top-right, bottom-right,
    /// bottom-left of the straightened picture. They must outline a convex shape.
    pub corners: [[f64; 2]; 4],
    /// Clockwise quarter turns applied after straightening: 0 to 3.
    pub quarter_turns: u8,
    /// Optional non-destructive tone curves (Master RGB + R/G/B channels).
    #[serde(default)]
    pub curves: Option<ToneCurves>,
}

/// Resolves a path parameter to a page of an artwork that can be changed.
/// Returns the page ID and the artwork ID.
async fn live_page(db: &SqlitePool, id: &str) -> Result<(String, String), ApiError> {
    let page_id = parse_id(id).ok_or(ApiError::not_found())?;
    let artwork_id: String = sqlx::query_scalar("SELECT artwork_id FROM page WHERE id = ?1")
        .bind(&page_id)
        .fetch_optional(db)
        .await?
        .ok_or(ApiError::not_found())?;
    let artwork_id = live_artwork(db, &artwork_id).await?;
    Ok((page_id, artwork_id))
}

#[utoipa::path(
    put,
    path = "/api/artworks/{id}/pages/order",
    request_body = PageOrder,
    params(
        ("id" = String, Path, description = "Artwork ID"),
        ("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; defaults to the first profile")
    ),
    responses(
        (status = 200, body = ArtworkDetail),
        (status = 400, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn reorder_pages(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    Path(id): Path<String>,
    body: Result<Json<PageOrder>, JsonRejection>,
) -> Result<Json<ArtworkDetail>, ApiError> {
    let artwork_id = live_artwork(&state.db, &id).await?;
    let order = json_body(body)?;

    let mut tx = state.db.begin().await?;
    let mut current: Vec<String> =
        sqlx::query_scalar("SELECT id FROM page WHERE artwork_id = ?1 ORDER BY id")
            .bind(&artwork_id)
            .fetch_all(&mut *tx)
            .await?;
    let mut wanted = order.page_ids.clone();
    wanted.sort();
    current.sort();
    if wanted != current {
        return Err(ApiError::invalid("page_ids"));
    }
    // Positions are unique per artwork: move everything out of the way first.
    sqlx::query("UPDATE page SET position = -1 - position WHERE artwork_id = ?1")
        .bind(&artwork_id)
        .execute(&mut *tx)
        .await?;
    for (position, page_id) in order.page_ids.iter().enumerate() {
        sqlx::query("UPDATE page SET position = ?1 WHERE id = ?2")
            .bind(i64::try_from(position).map_err(|_| ApiError::invalid("page_ids"))?)
            .bind(page_id)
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
    patch,
    path = "/api/pages/{id}",
    request_body = PagePatch,
    params(
        ("id" = String, Path, description = "Page ID"),
        ("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; defaults to the first profile")
    ),
    responses(
        (status = 200, description = "The artwork the page belongs to", body = ArtworkDetail),
        (status = 400, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn update_page(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    Path(id): Path<String>,
    body: Result<Json<PagePatch>, JsonRejection>,
) -> Result<Json<ArtworkDetail>, ApiError> {
    let (page_id, artwork_id) = live_page(&state.db, &id).await?;
    let patch = json_body(body)?;
    if let Some(label) = &patch.label {
        let label = clean_text(label.as_deref(), MAX_LABEL_CHARS, "label")?;
        sqlx::query(
            "UPDATE page SET label = ?1, updated_by = ?2, \
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?3",
        )
        .bind(label)
        .bind(&acting_profile)
        .bind(&page_id)
        .execute(&state.db)
        .await?;
    }
    load_artwork(&state, &artwork_id, &acting_profile)
        .await
        .map(Json)
}

#[utoipa::path(
    delete,
    path = "/api/pages/{id}",
    params(
        ("id" = String, Path, description = "Page ID"),
        ("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; defaults to the first profile")
    ),
    responses(
        (status = 200, description = "The artwork without the page", body = ArtworkDetail),
        (status = 404, body = ErrorBody),
        (status = 409, description = "`last_page`: an artwork keeps at least one page; delete the artwork instead", body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn delete_page(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    Path(id): Path<String>,
) -> Result<Json<ArtworkDetail>, ApiError> {
    let (page_id, artwork_id) = live_page(&state.db, &id).await?;

    let mut tx = state.db.begin().await?;
    let remaining: Vec<String> = sqlx::query_scalar(
        "SELECT id FROM page WHERE artwork_id = ?1 AND id <> ?2 ORDER BY position",
    )
    .bind(&artwork_id)
    .bind(&page_id)
    .fetch_all(&mut *tx)
    .await?;
    if remaining.is_empty() {
        return Err(conflict("last_page"));
    }
    sqlx::query("UPDATE artwork SET cover_page_id = NULL WHERE id = ?1 AND cover_page_id = ?2")
        .bind(&artwork_id)
        .bind(&page_id)
        .execute(&mut *tx)
        .await?;
    // The rows go; the file stays in the store until an explicit clean-up (SYSTEM_DESIGN).
    sqlx::query("DELETE FROM media_asset WHERE page_id = ?1")
        .bind(&page_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM page WHERE id = ?1")
        .bind(&page_id)
        .execute(&mut *tx)
        .await?;
    // Close the gap. Ascending order never collides: each page moves down or stays.
    for (position, remaining_id) in remaining.iter().enumerate() {
        sqlx::query("UPDATE page SET position = ?1 WHERE id = ?2")
            .bind(i64::try_from(position).unwrap_or(i64::MAX))
            .bind(remaining_id)
            .execute(&mut *tx)
            .await?;
    }
    db::touch_artwork(&mut tx, &artwork_id, &acting_profile).await?;
    tx.commit().await?;
    load_artwork(&state, &artwork_id, &acting_profile)
        .await
        .map(Json)
}

/// The image a page shows: the first image asset of the page.
#[derive(sqlx::FromRow)]
struct PageImage {
    sha256: String,
    mime_type: String,
    width: Option<i64>,
    height: Option<i64>,
    correction: Option<String>,
    trashed: bool,
}

async fn page_image(db: &SqlitePool, page_id: &str) -> Result<Option<PageImage>, sqlx::Error> {
    sqlx::query_as(
        "SELECT m.sha256, m.mime_type, m.width, m.height, p.correction, \
                a.trashed_at IS NOT NULL AS trashed \
         FROM page p \
         JOIN artwork a ON a.id = p.artwork_id \
         JOIN media_asset m ON m.page_id = p.id \
         WHERE p.id = ?1 AND m.role IN ('original', 'render') \
         ORDER BY m.id LIMIT 1",
    )
    .bind(page_id)
    .fetch_optional(db)
    .await
}

fn undecodable() -> ApiError {
    ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "undecodable_image")
}

/// Stores a recipe (or none) on the page and drops cached images of other recipes.
async fn store_correction(
    state: &AppState,
    page_id: &str,
    artwork_id: &str,
    acting_profile: &str,
    sha256: &str,
    correction: Option<&Correction>,
) -> Result<(), ApiError> {
    let mut tx = state.db.begin().await?;
    sqlx::query(
        "UPDATE page SET correction = ?1, updated_by = ?2, \
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?3",
    )
    .bind(correction.map(Correction::to_json))
    .bind(acting_profile)
    .bind(page_id)
    .execute(&mut *tx)
    .await?;
    db::touch_artwork(&mut tx, artwork_id, acting_profile).await?;
    tx.commit().await?;
    state.derivatives.forget_corrected(sha256, correction).await;
    Ok(())
}

#[utoipa::path(
    put,
    path = "/api/pages/{id}/correction",
    request_body = CorrectionInput,
    params(
        ("id" = String, Path, description = "Page ID"),
        ("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; defaults to the first profile")
    ),
    responses(
        (status = 200, description = "The artwork; the page's and cover's URLs and size now show the corrected image", body = ArtworkDetail),
        (status = 400, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody),
        (status = 422, description = "`undecodable_image`: the page image has no known pixel size", body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn put_correction(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    Path(id): Path<String>,
    body: Result<Json<CorrectionInput>, JsonRejection>,
) -> Result<Json<ArtworkDetail>, ApiError> {
    let (page_id, artwork_id) = live_page(&state.db, &id).await?;
    let input = json_body(body)?;
    let image = page_image(&state.db, &page_id)
        .await?
        .ok_or_else(undecodable)?;
    let size = image
        .width
        .zip(image.height)
        .and_then(|(width, height)| Some((u32::try_from(width).ok()?, u32::try_from(height).ok()?)))
        .ok_or_else(undecodable)?;
    let correction =
        Correction::new_with_curves(input.corners, input.quarter_turns, input.curves, size)
            .map_err(|err| match err {
                InvalidCorrection::Corners => ApiError::invalid("corners"),
                InvalidCorrection::QuarterTurns => ApiError::invalid("quarter_turns"),
                InvalidCorrection::Curves => ApiError::invalid("curves"),
            })?;

    store_correction(
        &state,
        &page_id,
        &artwork_id,
        &acting_profile,
        &image.sha256,
        Some(&correction),
    )
    .await?;
    load_artwork(&state, &artwork_id, &acting_profile)
        .await
        .map(Json)
}

#[utoipa::path(
    delete,
    path = "/api/pages/{id}/correction",
    params(
        ("id" = String, Path, description = "Page ID"),
        ("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; defaults to the first profile")
    ),
    responses(
        (status = 200, description = "The artwork; the page shows the image as imported again", body = ArtworkDetail),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn delete_correction(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    Path(id): Path<String>,
) -> Result<Json<ArtworkDetail>, ApiError> {
    let (page_id, artwork_id) = live_page(&state.db, &id).await?;
    if let Some(image) = page_image(&state.db, &page_id).await? {
        store_correction(
            &state,
            &page_id,
            &artwork_id,
            &acting_profile,
            &image.sha256,
            None,
        )
        .await?;
    }
    load_artwork(&state, &artwork_id, &acting_profile)
        .await
        .map(Json)
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
pub struct ShownQuery {
    /// Key of the recipe the URL was made for, as given in `thumbnail_url` and `preview_url`.
    /// When it names the page's current recipe the response may be cached forever.
    pub c: Option<String>,
}

/// Serves the page as shown: corrected when it has a recipe, as imported otherwise.
async fn shown(
    state: &AppState,
    id: &str,
    query: &ShownQuery,
    variant: Variant,
    caller: CallerKind,
) -> Result<Response, ApiError> {
    let page_id = parse_id(id).ok_or(ApiError::not_found())?;
    let image = page_image(&state.db, &page_id)
        .await?
        .ok_or(ApiError::not_found())?;
    if image.trashed && !caller.can_see_trashed() {
        return Err(ApiError::not_found());
    }
    let correction = parse_correction(image.correction.as_deref())?;
    let (path, current) = match &correction {
        Some(correction) => (
            state
                .derivatives
                .ensure_corrected(&image.sha256, &image.mime_type, correction, variant)
                .await,
            query.c.as_deref() == Some(correction.key().as_str()),
        ),
        // Without a recipe this URL has no fixed content: it must be asked for again.
        None => (
            state
                .derivatives
                .ensure(&image.sha256, &image.mime_type, variant)
                .await,
            false,
        ),
    };
    let path = path.map_err(media::derivative_error)?;
    media::serve_derivative(&path, current).await
}

#[utoipa::path(
    get,
    path = "/api/pages/{id}/thumb",
    params(("id" = String, Path, description = "Page ID"), ShownQuery),
    responses(
        (status = 200, description = "Thumbnail of the page as shown: corrected when it has a recipe", content_type = "image/jpeg", body = media::FileBytes),
        (status = 404, body = ErrorBody),
        (status = 422, body = ErrorBody),
        (status = 500, body = ErrorBody),
        (status = 501, body = ErrorBody)
    )
)]
pub async fn get_page_thumb(
    State(state): State<AppState>,
    caller: Option<Extension<CallerKind>>,
    Path(id): Path<String>,
    Query(query): Query<ShownQuery>,
) -> Result<Response, ApiError> {
    let caller = caller.map_or(CallerKind::Writer, |Extension(kind)| kind);
    shown(&state, &id, &query, Variant::Thumb, caller).await
}

#[utoipa::path(
    get,
    path = "/api/pages/{id}/preview",
    params(("id" = String, Path, description = "Page ID"), ShownQuery),
    responses(
        (status = 200, description = "Preview of the page as shown: corrected when it has a recipe", content_type = "image/jpeg", body = media::FileBytes),
        (status = 404, body = ErrorBody),
        (status = 422, body = ErrorBody),
        (status = 500, body = ErrorBody),
        (status = 501, body = ErrorBody)
    )
)]
pub async fn get_page_preview(
    State(state): State<AppState>,
    caller: Option<Extension<CallerKind>>,
    Path(id): Path<String>,
    Query(query): Query<ShownQuery>,
) -> Result<Response, ApiError> {
    let caller = caller.map_or(CallerKind::Writer, |Extension(kind)| kind);
    shown(&state, &id, &query, Variant::Preview, caller).await
}
