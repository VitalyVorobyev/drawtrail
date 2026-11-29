//! Integrity check of a library (ADR 0003): the database is sound, every file a row refers
//! to is present and still has the bytes its name promises, and nothing else lies in the
//! store. Read-only; safe next to a running server.

use std::{
    collections::BTreeSet,
    io,
    path::{Path, PathBuf},
};

use serde::Serialize;

use crate::{
    db,
    media::{MediaStore, hash_file, is_sha256},
    state::DATABASE_FILE,
};

/// The outcome of a check. `ok` is false when the database is damaged or a file is missing
/// or corrupt. Orphans and stray files are reported but are not failures: an orphan is what
/// an interrupted import or a removed page leaves behind, and is harmless.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct VerifyReport {
    pub ok: bool,
    pub library_id: String,
    /// SQLite's own integrity check passed.
    pub database_ok: bool,
    /// No row refers to a row that is not there.
    pub references_ok: bool,
    /// Distinct files the database refers to.
    pub originals_expected: u64,
    /// Of those, present with the right bytes.
    pub originals_verified: u64,
    pub bytes_verified: u64,
    /// Hashes the database refers to that have no file.
    pub missing: Vec<String>,
    /// Hashes whose file has other bytes, or another size, than recorded.
    pub corrupt: Vec<String>,
    /// Files in the store that no row refers to.
    pub orphans: Vec<String>,
    /// Files under `originals/` that are not named like an original at all.
    pub stray_files: Vec<String>,
}

#[derive(Debug)]
pub enum VerifyError {
    /// There is no library database at the configured path.
    LibraryNotFound,
    Io(io::Error),
    Database(sqlx::Error),
}

impl VerifyError {
    pub const fn code(&self) -> &'static str {
        match self {
            Self::LibraryNotFound => "library_not_found",
            Self::Io(_) => "io",
            Self::Database(_) => "database",
        }
    }
}

impl std::fmt::Display for VerifyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::LibraryNotFound => f.write_str("library_not_found"),
            Self::Io(err) => write!(f, "io: {err}"),
            Self::Database(err) => write!(f, "database: {err}"),
        }
    }
}

impl From<io::Error> for VerifyError {
    fn from(err: io::Error) -> Self {
        Self::Io(err)
    }
}

impl From<sqlx::Error> for VerifyError {
    fn from(err: sqlx::Error) -> Self {
        Self::Database(err)
    }
}

/// Every regular file under `dir`, with its path relative to `dir`.
fn files_under(dir: &Path) -> io::Result<Vec<(PathBuf, String)>> {
    let mut files = Vec::new();
    let mut pending = vec![(dir.to_path_buf(), String::new())];
    while let Some((dir, prefix)) = pending.pop() {
        let entries = match std::fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(err) if err.kind() == io::ErrorKind::NotFound => continue,
            Err(err) => return Err(err),
        };
        for entry in entries {
            let entry = entry?;
            let name = format!("{prefix}{}", entry.file_name().to_string_lossy());
            if entry.file_type()?.is_dir() {
                pending.push((entry.path(), format!("{name}/")));
            } else {
                files.push((entry.path(), name));
            }
        }
    }
    Ok(files)
}

pub async fn verify(library_dir: &Path) -> Result<VerifyReport, VerifyError> {
    let database = library_dir.join(DATABASE_FILE);
    if !database.is_file() {
        return Err(VerifyError::LibraryNotFound);
    }
    let pool = db::open_read_only(&database).await?;
    let read = async {
        let integrity: Vec<String> = sqlx::query_scalar("PRAGMA integrity_check")
            .fetch_all(&pool)
            .await?;
        let broken = sqlx::query("PRAGMA foreign_key_check")
            .fetch_all(&pool)
            .await?;
        let library_id = db::library_id(&pool).await?;
        let originals = db::referenced_originals(&pool).await?;
        Ok::<_, sqlx::Error>((
            integrity == ["ok"],
            broken.is_empty(),
            library_id,
            originals,
        ))
    }
    .await;
    pool.close().await;
    let (database_ok, references_ok, library_id, expected) = read?;

    let media = MediaStore::at(library_dir);
    let report = tokio::task::spawn_blocking(move || {
        let mut report = VerifyReport {
            ok: false,
            library_id,
            database_ok,
            references_ok,
            originals_expected: expected.len() as u64,
            originals_verified: 0,
            bytes_verified: 0,
            missing: Vec::new(),
            corrupt: Vec::new(),
            orphans: Vec::new(),
            stray_files: Vec::new(),
        };
        let mut referenced = BTreeSet::new();
        for (sha256, size) in expected {
            // A hash that is not one cannot be a file name; the row itself is damaged.
            if !is_sha256(&sha256) {
                report.corrupt.push(sha256);
                continue;
            }
            match hash_file(&media.original_path(&sha256)) {
                Ok((actual, actual_size))
                    if actual == sha256 && i64::try_from(actual_size) == Ok(size) =>
                {
                    report.originals_verified += 1;
                    report.bytes_verified += actual_size;
                }
                Ok(_) => report.corrupt.push(sha256.clone()),
                Err(err) if err.kind() == io::ErrorKind::NotFound => {
                    report.missing.push(sha256.clone());
                }
                Err(err) => return Err(err),
            }
            referenced.insert(sha256);
        }
        for (path, name) in files_under(media.originals_dir())? {
            let file_name = path
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or_default();
            if !is_sha256(file_name) || media.original_path(file_name) != path {
                if file_name != ".DS_Store" {
                    report.stray_files.push(name);
                }
            } else if !referenced.contains(file_name) {
                report.orphans.push(file_name.to_owned());
            }
        }
        report.orphans.sort();
        report.stray_files.sort();
        report.ok = report.database_ok
            && report.references_ok
            && report.missing.is_empty()
            && report.corrupt.is_empty();
        Ok::<_, io::Error>(report)
    })
    .await
    .map_err(io::Error::other)??;
    Ok(report)
}
