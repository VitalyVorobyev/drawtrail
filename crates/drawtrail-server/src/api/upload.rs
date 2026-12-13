//! Uploads: a new artwork, a further page, a file attached to an artwork.
//! Every file is streamed to staging and recognised by its content, never by its name.

use std::collections::HashMap;

use axum::{
    Json,
    extract::{
        Multipart, Path, State,
        multipart::{MultipartError, MultipartRejection},
    },
    http::StatusCode,
};
use utoipa::ToSchema;

use super::{
    ActingProfile,
    artworks::{ArtworkDetail, Asset, load_artwork},
    clean_text, conflict, live_artwork, parse_id,
};
use crate::{
    db,
    error::{ApiError, ErrorBody},
    import::{self, AddedPage, AttachmentRole, Imported, NewArtwork, OnDuplicate, Origin, Upload},
    media::{MIME_OCTET_STREAM, StagedFile, sniff_audio_mime, sniff_image_mime, sniff_video_mime},
    state::AppState,
};

const MAX_FILENAME_CHARS: usize = 255;
const MAX_LABEL_CHARS: usize = 100;

/// Multipart form of `POST /api/artworks`.
#[derive(ToSchema)]
#[allow(dead_code)]
pub struct ArtworkUpload {
    /// Profile ID of the artist.
    artist_id: String,
    /// Defaults to `paper`.
    origin: Option<Origin>,
    /// `skip`: when this artist already has a work outside the trash with exactly these bytes
    /// as a page image (`original`, or `render` for a digital work), nothing is created and that work is answered with `200` (the oldest,
    /// if there are several). Makes an upload safe to retry. Absent or `keep`: a new work
    /// regardless.
    on_duplicate: Option<OnDuplicate>,
    /// One image file.
    #[schema(value_type = String, format = Binary)]
    file: Vec<u8>,
}

/// Multipart form of `POST /api/artworks/{id}/pages`.
#[derive(ToSchema)]
#[allow(dead_code)]
pub struct PageUpload {
    /// Optional label of the new page.
    label: Option<String>,
    /// `skip`: when a page of this work already has exactly these bytes as its image, nothing is
    /// added and the work is answered with `200`. Makes adding a page safe to retry. Absent or
    /// `keep`: a new page regardless.
    on_duplicate: Option<OnDuplicate>,
    /// One image file.
    #[schema(value_type = String, format = Binary)]
    file: Vec<u8>,
}

/// Multipart form of `POST /api/artworks/{id}/assets`.
#[derive(ToSchema)]
#[allow(dead_code)]
pub struct AttachmentUpload {
    role: AttachmentRole,
    /// One file. `audio` must be a sound recording, `timelapse` a video or an image;
    /// `native_source` is kept as opaque bytes.
    #[schema(value_type = String, format = Binary)]
    file: Vec<u8>,
}

fn multipart_error(err: &MultipartError) -> ApiError {
    if err.status() == StatusCode::PAYLOAD_TOO_LARGE {
        ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large")
    } else {
        ApiError::invalid("body")
    }
}

fn unsupported() -> ApiError {
    ApiError::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, "unsupported_media_type").with_field("file")
}

/// A parsed upload form: the named text fields and the staged `file`.
struct Form {
    text: HashMap<&'static str, String>,
    staged: StagedFile,
    original_filename: Option<String>,
}

impl Form {
    /// Streams the `file` field to staging chunk by chunk; an error drops (and removes) the
    /// partial file. Text fields other than those named are ignored.
    async fn read(
        state: &AppState,
        multipart: Result<Multipart, MultipartRejection>,
        text_fields: &[&'static str],
    ) -> Result<Self, ApiError> {
        let mut multipart = multipart.map_err(|_| ApiError::invalid("body"))?;
        let mut text = HashMap::new();
        let mut file: Option<(StagedFile, Option<String>)> = None;
        while let Some(mut field) = multipart
            .next_field()
            .await
            .map_err(|e| multipart_error(&e))?
        {
            let name = field.name().map(str::to_owned);
            let name = name.as_deref();
            if name == Some("file") {
                if file.is_some() {
                    return Err(ApiError::invalid("file"));
                }
                let filename = field
                    .file_name()
                    .filter(|name| !name.is_empty())
                    .map(|name| name.chars().take(MAX_FILENAME_CHARS).collect::<String>());
                let mut writer = state.media.begin().await?;
                while let Some(chunk) = field.chunk().await.map_err(|e| multipart_error(&e))? {
                    writer.write(&chunk).await?;
                }
                file = Some((writer.finish().await?, filename));
            } else if let Some(known) = text_fields.iter().find(|known| Some(**known) == name) {
                text.insert(*known, field.text().await.map_err(|e| multipart_error(&e))?);
            }
        }
        let (staged, original_filename) = file.ok_or(ApiError::invalid("file"))?;
        if staged.size == 0 {
            return Err(ApiError::invalid("file"));
        }
        Ok(Self {
            text,
            staged,
            original_filename,
        })
    }

    fn text(&self, name: &str) -> Option<&str> {
        self.text.get(name).map(String::as_str)
    }

    fn into_upload(self, acting_profile: String, mime_type: &'static str) -> Upload {
        Upload {
            staged: self.staged,
            acting_profile,
            original_filename: self.original_filename,
            mime_type,
        }
    }
}

#[utoipa::path(
    post,
    path = "/api/artworks",
    request_body(content = ArtworkUpload, content_type = "multipart/form-data"),
    params(("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; defaults to the first profile")),
    responses(
        (status = 200, description = "With `on_duplicate=skip`: the artist's existing work with these bytes. Nothing was created", body = ArtworkDetail),
        (status = 201, description = "The new artwork. `duplicate_of` names works that already use the same bytes", body = ArtworkDetail),
        (status = 400, description = "`invalid_request` with the `field` at fault (`artist_id`, `origin`, `on_duplicate`, `file`), or `unknown_profile`", body = ErrorBody),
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
    let form = Form::read(&state, multipart, &["artist_id", "origin", "on_duplicate"]).await?;
    let artist_id = form
        .text("artist_id")
        .and_then(parse_id)
        .ok_or(ApiError::invalid("artist_id"))?;
    let origin = match form.text("origin") {
        None | Some("") => Origin::Paper,
        Some(text) => Origin::parse(text).ok_or(ApiError::invalid("origin"))?,
    };
    let on_duplicate = on_duplicate_field(&form)?;
    let mime_type = sniff_image_mime(&form.staged.head).ok_or_else(unsupported)?;
    if !db::profile_exists(&state.db, &artist_id).await? {
        return Err(ApiError::unknown_profile("artist_id"));
    }

    let upload = form.into_upload(acting_profile.clone(), mime_type);
    let new = NewArtwork {
        artist_id,
        origin,
        on_duplicate,
    };
    let (status, artwork) = match import::create_artwork(&state, upload, new).await? {
        Imported::Created(id) => (
            StatusCode::CREATED,
            load_artwork(&state, &id, &acting_profile).await?,
        ),
        // Read before the guard goes: emptying the trash at this moment cannot remove the work
        // between finding it and answering with it.
        Imported::Existing(id, _no_purge) => (
            StatusCode::OK,
            load_artwork(&state, &id, &acting_profile).await?,
        ),
    };
    Ok((status, Json(artwork)))
}

#[utoipa::path(
    post,
    path = "/api/artworks/{id}/pages",
    request_body(content = PageUpload, content_type = "multipart/form-data"),
    params(
        ("id" = String, Path, description = "Artwork ID"),
        ("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; defaults to the first profile")
    ),
    responses(
        (status = 200, description = "With `on_duplicate=skip`: a page of the artwork already has these bytes. Nothing was added", body = ArtworkDetail),
        (status = 201, description = "The artwork with the new page at the end", body = ArtworkDetail),
        (status = 400, description = "`invalid_request` with the `field` at fault (`label`, `on_duplicate`, `file`)", body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody),
        (status = 413, body = ErrorBody),
        (status = 415, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn add_page(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    Path(id): Path<String>,
    multipart: Result<Multipart, MultipartRejection>,
) -> Result<(StatusCode, Json<ArtworkDetail>), ApiError> {
    let artwork_id = live_artwork(&state.db, &id).await?;
    let form = Form::read(&state, multipart, &["label", "on_duplicate"]).await?;
    let label = clean_text(form.text("label"), MAX_LABEL_CHARS, "label")?;
    let on_duplicate = on_duplicate_field(&form)?;
    let mime_type = sniff_image_mime(&form.staged.head).ok_or_else(unsupported)?;

    let upload = form.into_upload(acting_profile.clone(), mime_type);
    let (status, artwork) = match import::add_page(
        &state,
        upload,
        &artwork_id,
        label.as_deref(),
        on_duplicate,
    )
    .await?
    {
        AddedPage::Created(_) => (
            StatusCode::CREATED,
            load_artwork(&state, &artwork_id, &acting_profile).await?,
        ),
        // Read before the guard goes, as for a new work.
        AddedPage::Existing(_no_purge) => (
            StatusCode::OK,
            load_artwork(&state, &artwork_id, &acting_profile).await?,
        ),
    };
    Ok((status, Json(artwork)))
}

/// The optional `on_duplicate` field of an upload of a work or a page.
fn on_duplicate_field(form: &Form) -> Result<OnDuplicate, ApiError> {
    match form.text("on_duplicate") {
        None => Ok(OnDuplicate::Keep),
        Some(text) => OnDuplicate::parse(text).ok_or(ApiError::invalid("on_duplicate")),
    }
}

/// Content type of an attachment, from its content and the role it was offered in.
fn attachment_mime(role: AttachmentRole, head: &[u8]) -> Option<&'static str> {
    match role {
        // A project file is opaque: stored and handed back, never interpreted.
        AttachmentRole::NativeSource => Some(MIME_OCTET_STREAM),
        // Some apps export the time-lapse as an animated image.
        AttachmentRole::Timelapse => sniff_video_mime(head).or_else(|| sniff_image_mime(head)),
        AttachmentRole::Audio => sniff_audio_mime(head),
    }
}

#[utoipa::path(
    post,
    path = "/api/artworks/{id}/assets",
    request_body(content = AttachmentUpload, content_type = "multipart/form-data"),
    params(
        ("id" = String, Path, description = "Artwork ID"),
        ("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; defaults to the first profile")
    ),
    responses(
        (status = 201, description = "The attached file", body = Asset),
        (status = 400, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody),
        (status = 413, body = ErrorBody),
        (status = 415, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn add_attachment(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    Path(id): Path<String>,
    multipart: Result<Multipart, MultipartRejection>,
) -> Result<(StatusCode, Json<Asset>), ApiError> {
    let artwork_id = live_artwork(&state.db, &id).await?;
    let form = Form::read(&state, multipart, &["role"]).await?;
    let role = form
        .text("role")
        .and_then(AttachmentRole::parse)
        .ok_or(ApiError::invalid("role"))?;
    let mime_type = attachment_mime(role, &form.staged.head).ok_or_else(unsupported)?;

    let upload = form.into_upload(acting_profile.clone(), mime_type);
    let asset_id = import::add_attachment(&state, upload, &artwork_id, role).await?;
    let artwork = load_artwork(&state, &artwork_id, &acting_profile).await?;
    let asset = artwork
        .assets
        .into_iter()
        .find(|asset| asset.id == asset_id)
        .ok_or_else(|| ApiError::internal("attachment", "missing after insert"))?;
    Ok((StatusCode::CREATED, Json(asset)))
}

#[utoipa::path(
    delete,
    path = "/api/assets/{id}",
    params(
        ("id" = String, Path, description = "ID of an asset attached to an artwork (not a page image)"),
        ("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; defaults to the first profile")
    ),
    responses(
        (status = 200, description = "The artwork without the attachment", body = ArtworkDetail),
        (status = 404, body = ErrorBody),
        (status = 409, description = "`asset_in_use`: a story or one of its earlier versions plays it", body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn delete_attachment(
    State(state): State<AppState>,
    ActingProfile(acting_profile): ActingProfile,
    Path(id): Path<String>,
) -> Result<Json<ArtworkDetail>, ApiError> {
    let asset_id = parse_id(&id).ok_or(ApiError::not_found())?;
    // Page images go with their page; only artwork-level attachments are removed here.
    let artwork_id: String = sqlx::query_scalar(
        "SELECT artwork_id FROM media_asset WHERE id = ?1 AND artwork_id IS NOT NULL",
    )
    .bind(&asset_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(ApiError::not_found())?;
    let artwork_id = live_artwork(&state.db, &artwork_id).await?;

    let mut tx = state.db.begin().await?;
    let in_use: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM story WHERE audio_asset_id = ?1) \
             OR EXISTS (SELECT 1 FROM story_revision WHERE audio_asset_id = ?1)",
    )
    .bind(&asset_id)
    .fetch_one(&mut *tx)
    .await?;
    if in_use {
        return Err(conflict("asset_in_use"));
    }
    // The row goes; the file stays in the store until an explicit clean-up (SYSTEM_DESIGN).
    sqlx::query("DELETE FROM media_asset WHERE id = ?1")
        .bind(&asset_id)
        .execute(&mut *tx)
        .await?;
    db::touch_artwork(&mut tx, &artwork_id, &acting_profile).await?;
    tx.commit().await?;
    load_artwork(&state, &artwork_id, &acting_profile)
        .await
        .map(Json)
}
