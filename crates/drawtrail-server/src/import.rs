//! The import path: the one place where irreplaceable data enters (see SYSTEM_DESIGN).
//!
//! 1. The upload is already staged, hashed and fsynced ([`crate::media::StagedFile`]). An image
//!    is measured there, before any lock is taken.
//! 2. It is committed to `originals/`.
//! 3. One transaction creates the asset row and whatever owns it: a new artwork with its first
//!    page, a further page of an existing artwork, or nothing more for an attachment.
//! 4. Derivatives of images are generated in the background; the caller does not wait.

use serde::{Deserialize, Serialize};
use sqlx::SqliteConnection;
use tokio::sync::OwnedRwLockReadGuard;
use utoipa::ToSchema;

use crate::{db, derivatives, error::ApiError, exif, media::StagedFile, state::AppState};

/// How a work came to be.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum Origin {
    Paper,
    Digital,
    Mixed,
}

impl Origin {
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "paper" => Some(Self::Paper),
            "digital" => Some(Self::Digital),
            "mixed" => Some(Self::Mixed),
            _ => None,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Paper => "paper",
            Self::Digital => "digital",
            Self::Mixed => "mixed",
        }
    }

    /// Role of a page image: a photo or scan of paper, or an exported render.
    const fn image_role(self) -> &'static str {
        match self {
            Self::Paper | Self::Mixed => "original",
            Self::Digital => "render",
        }
    }
}

/// What every import records about its file.
pub struct Upload {
    pub staged: StagedFile,
    /// The acting profile: recorded as importer (and creator of what the import creates).
    pub acting_profile: String,
    /// As uploaded. Metadata only.
    pub original_filename: Option<String>,
    /// Detected from the file content.
    pub mime_type: &'static str,
}

pub struct NewArtwork {
    pub artist_id: String,
    pub origin: Origin,
    pub on_duplicate: OnDuplicate,
}

/// What an upload of bytes that are already there does: the artist's in a work, for a new work;
/// the work's own, for a further page.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum OnDuplicate {
    /// A new work all the same (equal bytes do not mean the same work).
    #[default]
    Keep,
    /// Nothing new: the existing work is answered. For uploads that are retried.
    Skip,
}

impl OnDuplicate {
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "keep" => Some(Self::Keep),
            "skip" => Some(Self::Skip),
            _ => None,
        }
    }
}

/// Roles of files attached to an artwork as a whole. None of them is a page image.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AttachmentRole {
    /// The project file of a digital work, kept as opaque bytes.
    NativeSource,
    Timelapse,
    Audio,
}

impl AttachmentRole {
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "native_source" => Some(Self::NativeSource),
            "timelapse" => Some(Self::Timelapse),
            "audio" => Some(Self::Audio),
            _ => None,
        }
    }

    const fn as_str(self) -> &'static str {
        match self {
            Self::NativeSource => "native_source",
            Self::Timelapse => "timelapse",
            Self::Audio => "audio",
        }
    }
}

/// An asset row about to be written. Exactly one of `page_id` and `artwork_id` is set.
struct NewAsset<'a> {
    id: &'a str,
    page_id: Option<&'a str>,
    artwork_id: Option<&'a str>,
    role: &'a str,
    sha256: &'a str,
    size: i64,
    dimensions: Option<(u32, u32)>,
    capture_metadata: Option<String>,
    upload: &'a UploadMeta,
}

struct UploadMeta {
    acting_profile: String,
    original_filename: Option<String>,
    mime_type: &'static str,
}

async fn insert_asset(tx: &mut SqliteConnection, asset: NewAsset<'_>) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO media_asset \
         (id, page_id, artwork_id, role, sha256, mime_type, size_bytes, original_filename, \
          capture_metadata, width, height, imported_by) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
    )
    .bind(asset.id)
    .bind(asset.page_id)
    .bind(asset.artwork_id)
    .bind(asset.role)
    .bind(asset.sha256)
    .bind(asset.upload.mime_type)
    .bind(asset.size)
    .bind(&asset.upload.original_filename)
    .bind(&asset.capture_metadata)
    .bind(asset.dimensions.map(|(width, _)| i64::from(width)))
    .bind(asset.dimensions.map(|(_, height)| i64::from(height)))
    .bind(&asset.upload.acting_profile)
    .execute(tx)
    .await?;
    Ok(())
}

/// A file committed to the store, ready to be referenced by a row.
struct Stored {
    sha256: String,
    size: i64,
    meta: UploadMeta,
}

/// Bytes first: no row may exist before its file does.
async fn store(state: &AppState, upload: Upload) -> Result<Stored, ApiError> {
    let sha256 = upload.staged.sha256.clone();
    let size = i64::try_from(upload.staged.size).map_err(|_| ApiError::invalid("file"))?;
    state.media.commit(upload.staged).await?;
    Ok(Stored {
        sha256,
        size,
        meta: UploadMeta {
            acting_profile: upload.acting_profile,
            original_filename: upload.original_filename,
            mime_type: upload.mime_type,
        },
    })
}

/// An image that cannot be measured is still kept; the grid just lacks its size. Measured in
/// staging, before the store lock is taken: a HEIC asks an external tool, and nothing should
/// wait on that.
async fn measure(upload: &Upload) -> Option<(u32, u32)> {
    derivatives::dimensions(upload.staged.path(), upload.mime_type)
        .await
        .ok()
}

/// What [`create_artwork`] did.
#[derive(Debug)]
pub enum Imported {
    /// A new artwork with this ID.
    Created(String),
    /// Nothing: with [`OnDuplicate::Skip`], this artwork already has the bytes. The guard keeps
    /// the trash from being emptied until it is dropped, so the caller can still read the work
    /// it answers with.
    Existing(String, OwnedRwLockReadGuard<()>),
}

/// Creates a one-page artwork from a staged image, or, with [`OnDuplicate::Skip`], finds the
/// work that already holds these bytes.
pub async fn create_artwork(
    state: &AppState,
    upload: Upload,
    new: NewArtwork,
) -> Result<Imported, ApiError> {
    let dimensions = measure(&upload).await;
    let capture = exif::read_capture_metadata(upload.staged.path(), upload.mime_type).await;
    // Held until the row exists, so the file cannot be removed as unreferenced in between.
    let importing = state.store_lock.clone().read_owned().await;
    // When the bytes are already in a work, the store has them and this is a no-op that only
    // removes the staged copy.
    let stored = store(state, upload).await?;

    // `IMMEDIATE` takes the write lock before the look-up: a second upload of the same bytes
    // waits here until this one has committed, then finds its work. Two retries racing each
    // other therefore make one artwork.
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    if new.on_duplicate == OnDuplicate::Skip
        && let Some(existing) = live_work_with(&mut tx, &stored.sha256, &new.artist_id).await?
    {
        tx.rollback().await?;
        return Ok(Imported::Existing(existing, importing));
    }
    let artwork_id = db::new_id();
    let page_id = db::new_id();
    let acting = &stored.meta.acting_profile;
    let (created_date, created_precision) = match &capture {
        Some(meta) => (Some(meta.date.as_str()), "day"),
        None => (None, "unknown"),
    };
    sqlx::query(
        "INSERT INTO artwork \
         (id, artist_id, origin, created_date, created_date_precision, created_by) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )
    .bind(&artwork_id)
    .bind(&new.artist_id)
    .bind(new.origin.as_str())
    .bind(created_date)
    .bind(created_precision)
    .bind(acting)
    .execute(&mut *tx)
    .await?;
    sqlx::query("INSERT INTO page (id, artwork_id, position, created_by) VALUES (?1, ?2, 0, ?3)")
        .bind(&page_id)
        .bind(&artwork_id)
        .bind(acting)
        .execute(&mut *tx)
        .await?;
    insert_asset(
        &mut tx,
        NewAsset {
            id: &db::new_id(),
            page_id: Some(&page_id),
            artwork_id: None,
            role: new.origin.image_role(),
            sha256: &stored.sha256,
            size: stored.size,
            dimensions,
            capture_metadata: capture.as_ref().map(exif::CaptureMetadata::to_json),
            upload: &stored.meta,
        },
    )
    .await?;
    sqlx::query("UPDATE artwork SET cover_page_id = ?1 WHERE id = ?2")
        .bind(&page_id)
        .bind(&artwork_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    state
        .derivatives
        .queue(stored.sha256, stored.meta.mime_type.to_owned());
    drop(importing);
    Ok(Imported::Created(artwork_id))
}

/// The oldest work outside the trash by `artist_id` that has these bytes as a page image.
async fn live_work_with(
    tx: &mut SqliteConnection,
    sha256: &str,
    artist_id: &str,
) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT a.id FROM artwork a \
         JOIN page p ON p.artwork_id = a.id \
         JOIN media_asset m ON m.page_id = p.id \
         WHERE m.sha256 = ?1 AND m.role IN ('original', 'render') \
           AND a.artist_id = ?2 AND a.trashed_at IS NULL \
         ORDER BY a.created_at, a.id LIMIT 1",
    )
    .bind(sha256)
    .bind(artist_id)
    .fetch_optional(tx)
    .await
}

/// What [`add_page`] did.
#[derive(Debug)]
pub enum AddedPage {
    /// A new page with this ID.
    Created(String),
    /// Nothing: with [`OnDuplicate::Skip`], the artwork already has a page with these bytes. The
    /// guard keeps the trash from being emptied until it is dropped, as for [`Imported::Existing`].
    Existing(OwnedRwLockReadGuard<()>),
}

/// Adds a page with a staged image to the end of an existing artwork, or, with
/// [`OnDuplicate::Skip`], adds nothing when one of its pages already has these bytes.
pub async fn add_page(
    state: &AppState,
    upload: Upload,
    artwork_id: &str,
    label: Option<&str>,
    on_duplicate: OnDuplicate,
) -> Result<AddedPage, ApiError> {
    let dimensions = measure(&upload).await;
    let capture = exif::read_capture_metadata(upload.staged.path(), upload.mime_type).await;
    let importing = state.store_lock.clone().read_owned().await;
    let stored = store(state, upload).await?;

    let page_id = db::new_id();
    let acting = &stored.meta.acting_profile;
    // `IMMEDIATE`, as in [`create_artwork`]: two retries of the same page add it once.
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    let origin: String = sqlx::query_scalar("SELECT origin FROM artwork WHERE id = ?1")
        .bind(artwork_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ApiError::not_found())?;
    if on_duplicate == OnDuplicate::Skip
        && has_page_with(&mut tx, artwork_id, &stored.sha256).await?
    {
        tx.rollback().await?;
        return Ok(AddedPage::Existing(importing));
    }
    let origin =
        Origin::parse(&origin).ok_or_else(|| ApiError::internal("stored value", "origin"))?;
    sqlx::query(
        "INSERT INTO page (id, artwork_id, position, label, created_by) \
         VALUES (?1, ?2, (SELECT COALESCE(MAX(position), -1) + 1 FROM page WHERE artwork_id = ?2), ?3, ?4)",
    )
    .bind(&page_id)
    .bind(artwork_id)
    .bind(label)
    .bind(acting)
    .execute(&mut *tx)
    .await?;
    insert_asset(
        &mut tx,
        NewAsset {
            id: &db::new_id(),
            page_id: Some(&page_id),
            artwork_id: None,
            role: origin.image_role(),
            sha256: &stored.sha256,
            size: stored.size,
            dimensions,
            capture_metadata: capture.as_ref().map(exif::CaptureMetadata::to_json),
            upload: &stored.meta,
        },
    )
    .await?;
    db::touch_artwork(&mut tx, artwork_id, acting).await?;
    tx.commit().await?;

    state
        .derivatives
        .queue(stored.sha256, stored.meta.mime_type.to_owned());
    drop(importing);
    Ok(AddedPage::Created(page_id))
}

/// Whether a page of this artwork has these bytes as its image.
async fn has_page_with(
    tx: &mut SqliteConnection,
    artwork_id: &str,
    sha256: &str,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM page p \
         JOIN media_asset m ON m.page_id = p.id \
         WHERE p.artwork_id = ?1 AND m.sha256 = ?2 AND m.role IN ('original', 'render'))",
    )
    .bind(artwork_id)
    .bind(sha256)
    .fetch_one(tx)
    .await
}

/// Attaches a staged file to an artwork as a whole. Returns the asset ID.
pub async fn add_attachment(
    state: &AppState,
    upload: Upload,
    artwork_id: &str,
    role: AttachmentRole,
) -> Result<String, ApiError> {
    let _importing = state.store_lock.read().await;
    let stored = store(state, upload).await?;

    let asset_id = db::new_id();
    let mut tx = state.db.begin().await?;
    insert_asset(
        &mut tx,
        NewAsset {
            id: &asset_id,
            page_id: None,
            artwork_id: Some(artwork_id),
            role: role.as_str(),
            sha256: &stored.sha256,
            size: stored.size,
            dimensions: None,
            capture_metadata: None,
            upload: &stored.meta,
        },
    )
    .await?;
    db::touch_artwork(&mut tx, artwork_id, &stored.meta.acting_profile).await?;
    tx.commit().await?;
    Ok(asset_id)
}
