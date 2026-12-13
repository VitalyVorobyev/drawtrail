//! Portable export (ADR 0008): `manifest.json` plus `originals/<sha256>`, as a directory or
//! a ZIP. Readable without DrawTrail: the manifest is plain JSON and the originals are the
//! imported files, named by the SHA-256 of their bytes. Derivatives are not included.
//!
//! PIN hashes are deliberately left out (see ADR 0008, Outcome): a restored library has
//! profiles without PINs.

use std::{
    collections::BTreeMap,
    fs::File,
    io::{self, BufWriter, Write},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

use crate::{
    db,
    dump::{self, Row},
    media::{MediaStore, copy_hashed},
};

/// Version of the manifest layout. Bump it when the layout changes in a way an older reader
/// would misread; restore refuses versions it does not know.
pub const MANIFEST_VERSION: u32 = 1;

/// Marks a manifest as ours.
pub const FORMAT: &str = "drawtrail-export";

pub const MANIFEST_NAME: &str = "manifest.json";
pub const ORIGINALS_DIR: &str = "originals";

/// Profile columns that never leave the library.
const OMITTED_PROFILE_COLUMNS: [&str; 1] = db::SECRET_PROFILE_COLUMNS;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Manifest {
    /// Always `drawtrail-export`.
    pub format: String,
    pub manifest_version: u32,
    /// Version of the server that wrote the export.
    pub app_version: String,
    /// Version of the database schema the rows come from.
    pub schema_version: i64,
    /// UTC, RFC 3339.
    pub exported_at: String,
    pub library: ManifestLibrary,
    /// Always `omitted`: PIN hashes are not exported.
    pub pin_hashes: String,
    /// Every file of the export, ordered by hash.
    pub originals: Vec<ManifestOriginal>,
    /// Every row of every table, by table name: column name to value. Timestamps are UTC
    /// RFC 3339 text; `correction` and `capture_metadata` are JSON documents kept as text.
    pub tables: BTreeMap<String, Vec<Row>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManifestLibrary {
    pub id: String,
    pub name: String,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManifestOriginal {
    pub sha256: String,
    pub size_bytes: u64,
    /// Where the file is inside the export: always `originals/<sha256>`.
    pub path: String,
}

/// The path of an original inside an export.
pub fn original_entry(sha256: &str) -> String {
    format!("{ORIGINALS_DIR}/{sha256}")
}

#[derive(Debug)]
pub enum ExportError {
    Io(io::Error),
    Database(sqlx::Error),
    /// A file the database refers to is not in the store.
    OriginalMissing(String),
    /// A stored file no longer matches its name or recorded size.
    OriginalCorrupt(String),
    /// The output path is already taken.
    OutputExists,
}

impl ExportError {
    /// Machine-readable code.
    pub const fn code(&self) -> &'static str {
        match self {
            Self::Io(_) => "io",
            Self::Database(_) => "database",
            Self::OriginalMissing(_) => "original_missing",
            Self::OriginalCorrupt(_) => "original_corrupt",
            Self::OutputExists => "output_exists",
        }
    }

    /// The hash of the file the error is about, when there is one.
    pub fn sha256(&self) -> Option<&str> {
        match self {
            Self::OriginalMissing(sha256) | Self::OriginalCorrupt(sha256) => Some(sha256),
            _ => None,
        }
    }
}

impl std::fmt::Display for ExportError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(err) => write!(f, "io: {err}"),
            Self::Database(err) => write!(f, "database: {err}"),
            other => write!(f, "{}", other.code()),
        }
    }
}

impl From<io::Error> for ExportError {
    fn from(err: io::Error) -> Self {
        Self::Io(err)
    }
}

impl From<sqlx::Error> for ExportError {
    fn from(err: sqlx::Error) -> Self {
        Self::Database(err)
    }
}

impl From<zip::result::ZipError> for ExportError {
    fn from(err: zip::result::ZipError) -> Self {
        Self::Io(io::Error::other(err))
    }
}

/// What an export contains.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ExportSummary {
    pub library_id: String,
    pub manifest_version: u32,
    pub originals: u64,
    pub bytes: u64,
}

/// A manifest read from the database in one transaction, ready to be written out.
#[derive(Debug)]
pub struct Export {
    pub manifest: Manifest,
}

impl Export {
    /// Reads every row at one point in time.
    pub async fn prepare(db: &SqlitePool) -> Result<Self, ExportError> {
        let mut tx = db.begin().await?;
        let (id, name, created_at, schema_version, exported_at): (
            String,
            String,
            String,
            i64,
            String,
        ) = sqlx::query_as(
            "SELECT id, name, created_at, schema_version, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') \
             FROM library",
        )
        .fetch_one(&mut *tx)
        .await?;
        let mut tables = dump::all_tables(&mut tx).await?;
        for row in tables.get_mut("profile").into_iter().flatten() {
            for column in OMITTED_PROFILE_COLUMNS {
                row.remove(column);
            }
        }
        let originals: Vec<(String, i64)> = sqlx::query_as(
            "SELECT sha256, MAX(size_bytes) FROM media_asset GROUP BY sha256 ORDER BY sha256",
        )
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(Self {
            manifest: Manifest {
                format: FORMAT.to_owned(),
                manifest_version: MANIFEST_VERSION,
                app_version: env!("CARGO_PKG_VERSION").to_owned(),
                schema_version,
                exported_at,
                library: ManifestLibrary {
                    id,
                    name,
                    created_at,
                },
                pin_hashes: "omitted".to_owned(),
                originals: originals
                    .into_iter()
                    .map(|(sha256, size)| ManifestOriginal {
                        path: original_entry(&sha256),
                        sha256,
                        size_bytes: u64::try_from(size).unwrap_or(0),
                    })
                    .collect(),
                tables,
            },
        })
    }

    fn manifest_json(&self) -> Vec<u8> {
        let mut json = serde_json::to_vec_pretty(&self.manifest).expect("a manifest serialises");
        json.push(b'\n');
        json
    }

    fn summary(&self) -> ExportSummary {
        ExportSummary {
            library_id: self.manifest.library.id.clone(),
            manifest_version: self.manifest.manifest_version,
            originals: self.manifest.originals.len() as u64,
            bytes: self
                .manifest
                .originals
                .iter()
                .map(|original| original.size_bytes)
                .sum(),
        }
    }

    /// Copies one original into `out`, checking on the way that it still is what its name
    /// says: an export never passes on a damaged file silently.
    fn copy_original(
        media: &MediaStore,
        original: &ManifestOriginal,
        out: &mut impl Write,
    ) -> Result<(), ExportError> {
        let mut file = match File::open(media.original_path(&original.sha256)) {
            Ok(file) => file,
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                return Err(ExportError::OriginalMissing(original.sha256.clone()));
            }
            Err(err) => return Err(err.into()),
        };
        let (sha256, size) = copy_hashed(&mut file, out)?;
        if sha256 != original.sha256 || size != original.size_bytes {
            return Err(ExportError::OriginalCorrupt(original.sha256.clone()));
        }
        Ok(())
    }

    /// Writes the export as a ZIP to any writer, without seeking, so it can be streamed.
    /// Blocking. An error leaves an archive without its directory, which no reader accepts.
    pub fn write_zip<W: Write>(&self, media: &MediaStore, out: W) -> Result<W, ExportError> {
        let mut zip = ZipWriter::new_stream(out);
        let options = SimpleFileOptions::default().unix_permissions(0o644);
        zip.start_file(
            MANIFEST_NAME,
            options.compression_method(CompressionMethod::Deflated),
        )?;
        zip.write_all(&self.manifest_json())?;
        for original in &self.manifest.originals {
            // Pictures and recordings are compressed already; storing keeps them readable
            // by the simplest tools.
            zip.start_file(
                original_entry(&original.sha256),
                options
                    .compression_method(CompressionMethod::Stored)
                    .large_file(original.size_bytes >= u64::from(u32::MAX)),
            )?;
            Self::copy_original(media, original, &mut zip)?;
        }
        Ok(zip.finish()?.into_inner())
    }

    /// Writes the export as a directory, which must not exist or be empty. The manifest is
    /// written last: a directory without one is an export that did not finish. Blocking.
    pub fn write_dir(&self, media: &MediaStore, out: &Path) -> Result<(), ExportError> {
        if out.exists() && (!out.is_dir() || std::fs::read_dir(out)?.next().is_some()) {
            return Err(ExportError::OutputExists);
        }
        let originals = out.join(ORIGINALS_DIR);
        std::fs::create_dir_all(&originals)?;
        for original in &self.manifest.originals {
            let mut file = BufWriter::new(File::create(originals.join(&original.sha256))?);
            Self::copy_original(media, original, &mut file)?;
            file.into_inner().map_err(io::Error::from)?.sync_all()?;
        }
        let mut manifest = File::create(out.join(MANIFEST_NAME))?;
        manifest.write_all(&self.manifest_json())?;
        manifest.sync_all()?;
        Ok(())
    }

    /// Writes the export to `out`: a ZIP when the name ends in `.zip`, otherwise a directory.
    /// A ZIP appears under its name only when complete. Blocking.
    pub fn write_to(&self, media: &MediaStore, out: &Path) -> Result<ExportSummary, ExportError> {
        let is_zip = out
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("zip"));
        if !is_zip {
            self.write_dir(media, out)?;
            return Ok(self.summary());
        }
        if out.exists() {
            return Err(ExportError::OutputExists);
        }
        let partial = partial_path(out);
        let written = File::create(&partial)
            .map_err(ExportError::from)
            .and_then(|file| self.write_zip(media, BufWriter::new(file)))
            .and_then(|writer| Ok(writer.into_inner().map_err(io::Error::from)?.sync_all()?))
            .and_then(|()| Ok(std::fs::rename(&partial, out)?));
        if written.is_err() {
            let _ = std::fs::remove_file(&partial);
        }
        written.map(|()| self.summary())
    }
}

fn partial_path(out: &Path) -> PathBuf {
    let mut name = out.file_name().unwrap_or_default().to_os_string();
    name.push(".partial");
    out.with_file_name(name)
}

/// Exports the library in `library_dir` without disturbing a server that may be running on
/// it: the database is opened read-only and nothing in the library is created or removed.
pub async fn export_library(library_dir: &Path, out: &Path) -> Result<ExportSummary, ExportError> {
    let pool = db::open_read_only(&library_dir.join(crate::state::DATABASE_FILE)).await?;
    let export = Export::prepare(&pool).await;
    pool.close().await;
    let export = export?;
    let media = MediaStore::at(library_dir);
    let out = out.to_path_buf();
    tokio::task::spawn_blocking(move || export.write_to(&media, &out))
        .await
        .map_err(|err| ExportError::Io(io::Error::other(err)))?
}
