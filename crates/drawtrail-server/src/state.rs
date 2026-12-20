//! Shared application state: the open library.

use std::{io, path::Path, sync::Arc};

use sqlx::SqlitePool;
use tokio::sync::RwLock;

use crate::{
    access::WriteAccess, cf_jwt::CfAccessVerifier, config::Role, db, derivatives::Derivatives,
    google_photos::GooglePhotosService, hosts::AllowedHosts, media::MediaStore, sync::Replica,
};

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
    /// Set when this server is a read-only replica (ADR 0012); a primary has none.
    pub replica: Option<Arc<Replica>>,
    /// Names the server answers to besides the built-in ones (`DRAWTRAIL_ALLOWED_HOSTS`).
    pub allowed_hosts: AllowedHosts,
    /// Per-email / service-token write restriction on a primary (`DRAWTRAIL_WRITER_EMAILS`).
    pub write_access: WriteAccess,
    /// Optional Cloudflare Access JWT verifier (`DRAWTRAIL_CF_ACCESS_TEAM` / `_AUD`).
    pub cf_access: Option<Arc<CfAccessVerifier>>,
    /// Optional Google Photos Picker API client (`DRAWTRAIL_GOOGLE_CLIENT_ID` / `_SECRET`).
    pub google_photos: Option<Arc<GooglePhotosService>>,
    /// When `true` (set by `main.rs`), loopback checks require a TCP `ConnectInfo` peer address.
    /// Left `false` for in-process `oneshot` tests that carry no socket info.
    pub require_peer_info: bool,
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
        Self::open_as(library_dir, &Role::Primary).await
    }

    /// Opens the library as a primary or as a replica of one.
    pub async fn open_as(library_dir: &Path, role: &Role) -> Result<Self, OpenError> {
        std::fs::create_dir_all(library_dir).map_err(OpenError::Io)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let perms = std::fs::Permissions::from_mode(0o700);
            std::fs::set_permissions(library_dir, perms).map_err(OpenError::Io)?;
        }
        let media = Arc::new(MediaStore::open(library_dir).map_err(OpenError::Io)?);
        let db = db::open(&library_dir.join(DATABASE_FILE))
            .await
            .map_err(OpenError::Database)?;
        let derivatives = Arc::new(Derivatives::new(Arc::clone(&media)));
        let replica = match role {
            Role::Primary => {
                db::renew_revision_epoch(&db)
                    .await
                    .map_err(OpenError::Database)?;
                None
            }
            Role::Replica(config) => Some(Arc::new(
                Replica::new(library_dir, config.clone(), &db)
                    .await
                    .map_err(OpenError::Io)?,
            )),
        };
        Ok(Self {
            db,
            media,
            derivatives,
            store_lock: Arc::default(),
            replica,
            allowed_hosts: AllowedHosts::default(),
            write_access: WriteAccess::default(),
            cf_access: None,
            google_photos: None,
            require_peer_info: false,
        })
    }

    /// Lets queued derivative jobs finish, then closes the database cleanly (checkpoints the WAL).
    pub async fn close(&self) {
        self.derivatives.idle().await;
        self.db.close().await;
    }
}
