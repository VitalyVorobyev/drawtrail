//! Shared application state: the open library.

use std::{io, path::Path, sync::Arc};

use sqlx::SqlitePool;
use tokio::sync::RwLock;

use crate::{db, derivatives::Derivatives, media::MediaStore};

/// File name of the database inside the library directory.
pub const DATABASE_FILE: &str = "drawtrail.sqlite";

#[derive(Debug, Clone)]
pub struct AppState {
    pub db: SqlitePool,
    pub media: Arc<MediaStore>,
    pub derivatives: Arc<Derivatives>,
    /// Keeps file removal apart from imports: an import holds it shared from committing its
    /// file until its row exists; emptying the trash holds it exclusively while it decides
    /// which files nothing refers to and removes them.
    pub store_lock: Arc<RwLock<()>>,
}

#[derive(Debug)]
pub enum OpenError {
    Io(io::Error),
    Database(sqlx::Error),
}

impl std::fmt::Display for OpenError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(err) => write!(f, "library directory: {err}"),
            Self::Database(err) => write!(f, "library database: {err}"),
        }
    }
}

impl std::error::Error for OpenError {}

impl AppState {
    /// Opens the library in `library_dir`, creating it on first start: directory layout,
    /// database, migrations, the library row and a default profile.
    pub async fn open(library_dir: &Path) -> Result<Self, OpenError> {
        std::fs::create_dir_all(library_dir).map_err(OpenError::Io)?;
        let media = Arc::new(MediaStore::open(library_dir).map_err(OpenError::Io)?);
        let db = db::open(&library_dir.join(DATABASE_FILE))
            .await
            .map_err(OpenError::Database)?;
        let derivatives = Arc::new(Derivatives::new(Arc::clone(&media)));
        Ok(Self {
            db,
            media,
            derivatives,
            store_lock: Arc::default(),
        })
    }

    /// Lets queued derivative jobs finish, then closes the database cleanly (checkpoints the WAL).
    pub async fn close(&self) {
        self.derivatives.idle().await;
        self.db.close().await;
    }
}
