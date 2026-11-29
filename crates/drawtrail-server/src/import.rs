//! The import path: the one place where irreplaceable data enters (see SYSTEM_DESIGN).
//!
//! 1. The upload is already staged, hashed and fsynced ([`crate::media::StagedFile`]).
//! 2. It is committed to `originals/`.
//! 3. One transaction creates the asset row and whatever owns it: a new artwork with its first
//!    page, a further page of an existing artwork, or nothing more for an attachment.
//! 4. Derivatives of images are generated in the background; the caller does not wait.

use serde::{Deserialize, Serialize};
use sqlx::SqliteConnection;
use utoipa::ToSchema;

use crate::{db, error::ApiError, media::StagedFile, state::AppState};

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
          width, height, imported_by) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
    )
    .bind(asset.id)
    .bind(asset.page_id)
    .bind(asset.artwork_id)
    .bind(asset.role)
    .bind(asset.sha256)
    .bind(asset.upload.mime_type)
    .bind(asset.size)
    .bind(&asset.upload.original_filename)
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

/// An image that cannot be measured is still kept; the grid just lacks its size.
async fn measure(state: &AppState, stored: &Stored) -> Option<(u32, u32)> {
    state
        .derivatives
        .dimensions(&stored.sha256, stored.meta.mime_type)
        .await
        .ok()
}

/// Creates a one-page artwork from a staged image. Returns the artwork ID.
pub async fn create_artwork(
    state: &AppState,
    upload: Upload,
    new: NewArtwork,
) -> Result<String, ApiError> {
    // Held until the row exists, so the file cannot be removed as unreferenced in between.
    let _importing = state.store_lock.read().await;
    let stored = store(state, upload).await?;
    let dimensions = measure(state, &stored).await;

    let artwork_id = db::new_id();
    let page_id = db::new_id();
    let acting = &stored.meta.acting_profile;
    let mut tx = state.db.begin().await?;
    sqlx::query("INSERT INTO artwork (id, artist_id, origin, created_by) VALUES (?1, ?2, ?3, ?4)")
        .bind(&artwork_id)
        .bind(&new.artist_id)
        .bind(new.origin.as_str())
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
    Ok(artwork_id)
}

/// Adds a page with a staged image to the end of an existing artwork. Returns the page ID.
pub async fn add_page(
    state: &AppState,
    upload: Upload,
    artwork_id: &str,
    label: Option<&str>,
) -> Result<String, ApiError> {
    let _importing = state.store_lock.read().await;
    let stored = store(state, upload).await?;
    let dimensions = measure(state, &stored).await;

    let page_id = db::new_id();
    let acting = &stored.meta.acting_profile;
    let mut tx = state.db.begin().await?;
    let origin: String = sqlx::query_scalar("SELECT origin FROM artwork WHERE id = ?1")
        .bind(artwork_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ApiError::not_found())?;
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
            upload: &stored.meta,
        },
    )
    .await?;
    db::touch_artwork(&mut tx, artwork_id, acting).await?;
    tx.commit().await?;

    state
        .derivatives
        .queue(stored.sha256, stored.meta.mime_type.to_owned());
    Ok(page_id)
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
            upload: &stored.meta,
        },
    )
    .await?;
    db::touch_artwork(&mut tx, artwork_id, &stored.meta.acting_profile).await?;
    tx.commit().await?;
    Ok(asset_id)
}
