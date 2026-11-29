//! The import path: the one place where irreplaceable data enters (see SYSTEM_DESIGN).
//!
//! 1. The upload is already staged, hashed and fsynced ([`crate::media::StagedFile`]).
//! 2. It is committed to `originals/`.
//! 3. One transaction creates the artwork, its page and the asset row.
//! 4. Derivatives are generated in the background; the caller does not wait.

use serde::{Deserialize, Serialize};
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

    /// Role of the first image of a new work: a photo or scan of paper, or an exported render.
    const fn image_role(self) -> &'static str {
        match self {
            Self::Paper | Self::Mixed => "original",
            Self::Digital => "render",
        }
    }
}

pub struct NewArtwork {
    pub artist_id: String,
    pub origin: Origin,
    /// The acting profile: recorded as creator and importer.
    pub acting_profile: String,
    /// As uploaded. Metadata only.
    pub original_filename: Option<String>,
    /// Detected from the file content.
    pub mime_type: &'static str,
}

/// Creates a one-page artwork from a staged upload. Returns the artwork ID.
pub async fn create_artwork(
    state: &AppState,
    staged: StagedFile,
    new: NewArtwork,
) -> Result<String, ApiError> {
    let sha256 = staged.sha256.clone();
    let size = i64::try_from(staged.size).map_err(|_| ApiError::invalid("file"))?;

    // Bytes first: no row may exist before its file does.
    state.media.commit(staged).await?;

    // An image that cannot be measured is still kept; the grid just lacks its size.
    let dimensions = state
        .derivatives
        .dimensions(&sha256, new.mime_type)
        .await
        .ok();

    let artwork_id = db::new_id();
    let page_id = db::new_id();
    let mut tx = state.db.begin().await?;
    sqlx::query("INSERT INTO artwork (id, artist_id, origin, created_by) VALUES (?1, ?2, ?3, ?4)")
        .bind(&artwork_id)
        .bind(&new.artist_id)
        .bind(new.origin.as_str())
        .bind(&new.acting_profile)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO page (id, artwork_id, position, created_by) VALUES (?1, ?2, 0, ?3)")
        .bind(&page_id)
        .bind(&artwork_id)
        .bind(&new.acting_profile)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO media_asset \
         (id, page_id, role, sha256, mime_type, size_bytes, original_filename, width, height, imported_by) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
    )
    .bind(db::new_id())
    .bind(&page_id)
    .bind(new.origin.image_role())
    .bind(&sha256)
    .bind(new.mime_type)
    .bind(size)
    .bind(&new.original_filename)
    .bind(dimensions.map(|(width, _)| i64::from(width)))
    .bind(dimensions.map(|(_, height)| i64::from(height)))
    .bind(&new.acting_profile)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE artwork SET cover_page_id = ?1 WHERE id = ?2")
        .bind(&page_id)
        .bind(&artwork_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    state.derivatives.queue(sha256, new.mime_type.to_owned());

    Ok(artwork_id)
}
