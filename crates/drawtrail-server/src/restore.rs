//! Restore of an export into an empty library (ADR 0008).
//!
//! Everything is built in a hidden directory next to the target and checked there: archive
//! structure, every checksum, every row, every reference. Only a restore without a single
//! problem is renamed into place; any other outcome removes the staging directory and leaves
//! the target as it was. The result is a report of codes and data, never prose.
//!
//! No name from an archive is ever used as a path. Entries are recognised as exactly
//! `manifest.json` or `originals/<64 hex digits>`; the file is then written under a path
//! derived from the validated hash.

use std::{
    collections::{BTreeMap, BTreeSet},
    fs::File,
    io::{self, BufReader, BufWriter, Read},
    path::{Path, PathBuf},
};

use serde::Serialize;
use serde_json::Value;
use sqlx::SqlitePool;
use uuid::Uuid;
use zip::ZipArchive;

use crate::{
    db,
    dump::{self, InsertError},
    export::{FORMAT, MANIFEST_NAME, MANIFEST_VERSION, Manifest, ORIGINALS_DIR, original_entry},
    media::{MediaStore, copy_hashed, is_sha256},
    state::DATABASE_FILE,
};

/// Problems listed in a report; more than this many are counted, not listed.
const MAX_PROBLEMS: usize = 200;

/// The largest manifest read into memory.
const MAX_MANIFEST_BYTES: u64 = 512 * 1024 * 1024;

/// One thing wrong with an archive. `code` is one of:
///
/// - `library_not_empty`: the target library exists and has content.
/// - `archive_unreadable`: the source is missing, not a ZIP or directory, or truncated.
/// - `archive_corrupt`: an entry cannot be read back (`path`).
/// - `unsafe_path`: an absolute path, `..`, a backslash or a symbolic link (`path`).
/// - `unexpected_entry`: a file that does not belong in an export (`path`).
/// - `duplicate_entry`: two entries with one name.
/// - `manifest_missing`, `manifest_invalid`, `unsupported_manifest_version`,
///   `unsupported_schema_version`.
/// - `original_missing`, `checksum_mismatch`, `size_mismatch`: a file named in the manifest
///   (`path`).
/// - `unexpected_original`: a file under `originals/` the manifest does not name (`path`).
/// - `unknown_table`, `unknown_column`, `invalid_row`: a row that this schema cannot hold
///   (`table`, `row`, `id`).
/// - `broken_reference`: a row that refers to a row that is not there (`table`, `id`).
/// - `asset_without_original`: an asset row whose file is not in the export (`table`, `id`).
/// - `io`, `database`: the restore itself failed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Problem {
    pub code: &'static str,
    /// Path inside the archive.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub table: Option<String>,
    /// Position of the row in its table in the manifest, from zero.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row: Option<u64>,
    /// The row's `id`, when it has one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
}

impl Problem {
    const fn new(code: &'static str) -> Self {
        Self {
            code,
            path: None,
            table: None,
            row: None,
            id: None,
        }
    }

    fn at(code: &'static str, path: impl Into<String>) -> Self {
        Self {
            path: Some(path.into()),
            ..Self::new(code)
        }
    }

    fn in_row(code: &'static str, table: &str, row: Option<u64>, id: Option<String>) -> Self {
        Self {
            table: Some(table.to_owned()),
            row,
            id,
            ..Self::new(code)
        }
    }
}

/// The outcome of a restore. `ok` means the library is in place; otherwise nothing was
/// created and `problems` says why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RestoreReport {
    pub ok: bool,
    pub manifest_version: Option<u32>,
    pub library_id: Option<String>,
    /// Files verified and stored.
    pub originals: u64,
    pub bytes: u64,
    /// Rows written, by table.
    pub rows: BTreeMap<String, u64>,
    pub problems: Vec<Problem>,
    /// Problems found beyond the ones listed.
    pub problems_omitted: u64,
}

impl RestoreReport {
    const fn new() -> Self {
        Self {
            ok: false,
            manifest_version: None,
            library_id: None,
            originals: 0,
            bytes: 0,
            rows: BTreeMap::new(),
            problems: Vec::new(),
            problems_omitted: 0,
        }
    }

    fn problem(&mut self, problem: Problem) {
        if self.problems.len() < MAX_PROBLEMS {
            self.problems.push(problem);
        } else {
            self.problems_omitted += 1;
        }
    }

    fn failed(&self) -> bool {
        !self.problems.is_empty()
    }

    fn io(&mut self, context: &'static str, err: impl std::fmt::Display) {
        eprintln!("restore: {context}: {err}");
        self.problem(Problem::new("io"));
    }
}

/// What an entry name means. Nothing else is accepted.
#[derive(Debug, PartialEq, Eq)]
enum Entry {
    Manifest,
    Original(String),
    /// The `originals/` directory itself, and files macOS adds on its own.
    Ignored,
    Unsafe,
    Unexpected,
}

fn classify(name: &str) -> Entry {
    let bytes = name.as_bytes();
    let drive = bytes.len() >= 2 && bytes[1] == b':';
    if name.starts_with('/')
        || drive
        || name.contains('\\')
        || name.contains('\0')
        || name.split('/').any(|part| part == "..")
    {
        return Entry::Unsafe;
    }
    if name == MANIFEST_NAME {
        return Entry::Manifest;
    }
    if name == ORIGINALS_DIR || name == "originals/" {
        return Entry::Ignored;
    }
    if name == ".DS_Store" || name.ends_with("/.DS_Store") || name.starts_with("__MACOSX/") {
        return Entry::Ignored;
    }
    match name.strip_prefix("originals/") {
        Some(sha256) if is_sha256(sha256) => Entry::Original(sha256.to_owned()),
        _ => Entry::Unexpected,
    }
}

/// An export being read: a directory or a ZIP.
enum Source {
    Dir(PathBuf),
    Zip(Box<ZipArchive<BufReader<File>>>),
}

/// What a first pass over the source found.
#[derive(Default)]
struct Listing {
    has_manifest: bool,
    originals: BTreeSet<String>,
}

impl Source {
    fn open(path: &Path) -> Option<Self> {
        let metadata = std::fs::symlink_metadata(path).ok()?;
        if metadata.is_dir() {
            return Some(Self::Dir(path.to_path_buf()));
        }
        if !metadata.is_file() {
            return None;
        }
        // A truncated ZIP has lost its directory, which is at the end, and fails here.
        let archive = ZipArchive::new(BufReader::new(File::open(path).ok()?)).ok()?;
        Some(Self::Zip(Box::new(archive)))
    }

    /// Looks at every entry's name and kind without reading content.
    fn list(&mut self, report: &mut RestoreReport) -> Listing {
        let mut listing = Listing::default();
        let mut record =
            |name: &str, symlink: bool, directory: bool, report: &mut RestoreReport| {
                let entry = if symlink {
                    Entry::Unsafe
                } else {
                    classify(name)
                };
                match entry {
                    Entry::Manifest if !directory => listing.has_manifest = true,
                    Entry::Original(sha256) if !directory => {
                        listing.originals.insert(sha256);
                    }
                    Entry::Ignored => {}
                    Entry::Unsafe => report.problem(Problem::at("unsafe_path", name)),
                    Entry::Manifest | Entry::Original(_) | Entry::Unexpected => {
                        report.problem(Problem::at("unexpected_entry", name));
                    }
                }
            };
        match self {
            Self::Zip(archive) => {
                if archive.has_duplicate_names() {
                    report.problem(Problem::new("duplicate_entry"));
                }
                for index in 0..archive.len() {
                    match archive.by_index_raw(index) {
                        Ok(file) => match file.name() {
                            Ok(name) => record(&name, file.is_symlink(), file.is_dir(), report),
                            Err(_) => report.problem(Problem::new("unsafe_path")),
                        },
                        Err(_) => report.problem(Problem::new("archive_corrupt")),
                    }
                }
            }
            Self::Dir(root) => {
                let mut pending = vec![(root.clone(), String::new())];
                while let Some((dir, prefix)) = pending.pop() {
                    let entries = match std::fs::read_dir(&dir) {
                        Ok(entries) => entries,
                        Err(err) => {
                            report.io("reading the export directory", err);
                            continue;
                        }
                    };
                    for entry in entries.flatten() {
                        let Some(file_name) = entry.file_name().to_str().map(str::to_owned) else {
                            report.problem(Problem::new("unexpected_entry"));
                            continue;
                        };
                        let name = format!("{prefix}{file_name}");
                        let Ok(kind) = entry.file_type() else {
                            report.problem(Problem::at("archive_corrupt", name));
                            continue;
                        };
                        // Only `originals/` is entered; nothing else may be a directory.
                        if kind.is_dir() && prefix.is_empty() && name == ORIGINALS_DIR {
                            pending.push((entry.path(), format!("{name}/")));
                        } else if kind.is_dir() && classify(&format!("{name}/")) == Entry::Ignored {
                            // `__MACOSX/`
                        } else {
                            record(&name, kind.is_symlink(), kind.is_dir(), report);
                        }
                    }
                }
            }
        }
        listing
    }

    /// Opens an entry by its exact, already validated name.
    fn read<'a>(&'a mut self, name: &str) -> io::Result<Box<dyn Read + 'a>> {
        match self {
            Self::Dir(root) => {
                // `name` is `manifest.json` or `originals/<hash>`: fixed text plus hex digits.
                let path = root.join(name);
                if !std::fs::symlink_metadata(&path)?.is_file() {
                    return Err(io::Error::other("not a regular file"));
                }
                Ok(Box::new(File::open(path)?))
            }
            Self::Zip(archive) => Ok(Box::new(archive.by_name(name).map_err(io::Error::other)?)),
        }
    }
}

/// Removes the staging directory unless the restore made it the library.
struct Staging {
    dir: PathBuf,
    keep: bool,
}

impl Drop for Staging {
    fn drop(&mut self) {
        if !self.keep {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }
}

/// True when there is no library at `dir`: it does not exist, or is an empty directory.
fn target_is_empty(dir: &Path) -> io::Result<bool> {
    match std::fs::read_dir(dir) {
        Ok(entries) => {
            for entry in entries {
                if entry?.file_name() != ".DS_Store" {
                    return Ok(false);
                }
            }
            Ok(true)
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(true),
        Err(err) => Err(err),
    }
}

fn parse_manifest(bytes: &[u8], report: &mut RestoreReport) -> Option<Manifest> {
    let Ok(value) = serde_json::from_slice::<Value>(bytes) else {
        report.problem(Problem::at("manifest_invalid", MANIFEST_NAME));
        return None;
    };
    // The version is read before anything else: a newer layout is refused, not guessed at.
    let version = value
        .get("manifest_version")
        .and_then(Value::as_u64)
        .and_then(|version| u32::try_from(version).ok());
    if value.get("format").and_then(Value::as_str) != Some(FORMAT) || version.is_none() {
        report.problem(Problem::at("manifest_invalid", MANIFEST_NAME));
        return None;
    }
    report.manifest_version = version;
    if version != Some(MANIFEST_VERSION) {
        report.problem(Problem::at("unsupported_manifest_version", MANIFEST_NAME));
        return None;
    }
    let Ok(manifest) = serde_json::from_value::<Manifest>(value) else {
        report.problem(Problem::at("manifest_invalid", MANIFEST_NAME));
        return None;
    };
    report.library_id = Some(manifest.library.id.clone());
    if manifest.schema_version > db::SCHEMA_VERSION {
        report.problem(Problem::at("unsupported_schema_version", MANIFEST_NAME));
        return None;
    }
    Some(manifest)
}

/// Reads the archive into the staging directory, verifying every file. Blocking.
fn stage_files(source_path: &Path, staging: &Path, report: &mut RestoreReport) -> Option<Manifest> {
    let Some(mut source) = Source::open(source_path) else {
        report.problem(Problem::new("archive_unreadable"));
        return None;
    };
    let listing = source.list(report);
    if !listing.has_manifest {
        report.problem(Problem::at("manifest_missing", MANIFEST_NAME));
        return None;
    }
    let mut bytes = Vec::new();
    let read = source
        .read(MANIFEST_NAME)
        .and_then(|reader| reader.take(MAX_MANIFEST_BYTES + 1).read_to_end(&mut bytes));
    if read.is_err() {
        report.problem(Problem::at("archive_corrupt", MANIFEST_NAME));
        return None;
    }
    if bytes.len() as u64 > MAX_MANIFEST_BYTES {
        report.problem(Problem::at("manifest_invalid", MANIFEST_NAME));
        return None;
    }
    let manifest = parse_manifest(&bytes, report)?;

    let media = MediaStore::at(staging);
    let mut named = BTreeSet::new();
    for original in &manifest.originals {
        // The hash is validated before it becomes part of any path; the manifest's own
        // `path` field is only compared, never followed.
        if !is_sha256(&original.sha256) {
            report.problem(Problem::at("manifest_invalid", MANIFEST_NAME));
            continue;
        }
        let entry = original_entry(&original.sha256);
        if original.path != entry {
            report.problem(Problem::at("unsafe_path", original.path.clone()));
            continue;
        }
        if !named.insert(original.sha256.clone()) {
            report.problem(Problem::at("duplicate_entry", entry));
            continue;
        }
        if !listing.originals.contains(&original.sha256) {
            report.problem(Problem::at("original_missing", entry));
            continue;
        }
        let target = media.original_path(&original.sha256);
        let copied = (|| {
            std::fs::create_dir_all(target.parent().expect("an original has a parent"))?;
            let mut out = BufWriter::new(File::create(&target)?);
            // One byte more than declared is enough to see that a file is too long, and
            // keeps a hostile archive from filling the disk.
            let mut reader = source.read(&entry)?.take(original.size_bytes + 1);
            let result = copy_hashed(&mut reader, &mut out)?;
            let file = out.into_inner().map_err(io::Error::from)?;
            file.sync_all()?;
            let mut permissions = file.metadata()?.permissions();
            permissions.set_readonly(true);
            std::fs::set_permissions(&target, permissions)?;
            Ok::<_, io::Error>(result)
        })();
        match copied {
            Ok((_, size)) if size != original.size_bytes => {
                report.problem(Problem::at("size_mismatch", entry));
            }
            Ok((sha256, _)) if sha256 != original.sha256 => {
                report.problem(Problem::at("checksum_mismatch", entry));
            }
            Ok((_, size)) => {
                report.originals += 1;
                report.bytes += size;
            }
            // A ZIP entry that fails its own checksum, or ends early, surfaces here.
            Err(_) => report.problem(Problem::at("archive_corrupt", entry)),
        }
    }
    for extra in listing.originals.difference(&named) {
        report.problem(Problem::at("unexpected_original", original_entry(extra)));
    }
    Some(manifest)
}

fn row_id(row: &dump::Row) -> Option<String> {
    row.get("id").and_then(Value::as_str).map(str::to_owned)
}

/// Writes every row and checks every reference. Nothing is committed if anything is wrong.
async fn fill_database(
    pool: &SqlitePool,
    manifest: &Manifest,
    report: &mut RestoreReport,
) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query(
        "INSERT INTO library (id, name, schema_version, created_at) VALUES (?1, ?2, ?3, ?4)",
    )
    .bind(&manifest.library.id)
    .bind(&manifest.library.name)
    .bind(db::SCHEMA_VERSION)
    .bind(&manifest.library.created_at)
    .execute(&mut *tx)
    .await?;

    for table in manifest.tables.keys() {
        if !db::CONTENT_TABLES.contains(&table.as_str()) {
            report.problem(Problem::in_row("unknown_table", table, None, None));
        }
    }
    for table in db::CONTENT_TABLES {
        let Some(rows) = manifest.tables.get(table) else {
            continue;
        };
        let columns = db::table_columns(&mut tx, table).await?;
        let mut written = 0;
        for (index, row) in rows.iter().enumerate() {
            if table == "profile"
                && db::SECRET_PROFILE_COLUMNS
                    .iter()
                    .any(|column| row.contains_key(*column))
            {
                report.problem(Problem::in_row(
                    "invalid_row",
                    table,
                    Some(index as u64),
                    row_id(row),
                ));
                continue;
            }
            if table == "media_asset"
                && !row
                    .get("mime_type")
                    .and_then(Value::as_str)
                    .is_some_and(crate::media::is_allowed_mime)
            {
                report.problem(Problem::in_row(
                    "invalid_row",
                    table,
                    Some(index as u64),
                    row_id(row),
                ));
                continue;
            }
            let code = match dump::insert(&mut tx, table, &columns, row).await {
                Ok(()) => {
                    written += 1;
                    continue;
                }
                Err(InsertError::UnknownColumn) => "unknown_column",
                Err(InsertError::UnsupportedValue | InsertError::Rejected(_)) => "invalid_row",
            };
            report.problem(Problem::in_row(
                code,
                table,
                Some(index as u64),
                row_id(row),
            ));
        }
        report.rows.insert(table.to_owned(), written);
    }

    // Rows went in without foreign-key enforcement so that every broken reference can be
    // named here, instead of the first one aborting the restore.
    let broken: Vec<(String, Option<i64>)> = sqlx::query_as("PRAGMA foreign_key_check")
        .fetch_all(&mut *tx)
        .await?;
    for (table, rowid) in broken {
        let id: Option<String> = match rowid {
            Some(rowid) if db::CONTENT_TABLES.contains(&table.as_str()) => {
                let has_id = db::table_columns(&mut tx, &table)
                    .await?
                    .iter()
                    .any(|column| column == "id");
                if has_id {
                    sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
                        "SELECT id FROM \"{table}\" WHERE rowid = ?1"
                    )))
                    .bind(rowid)
                    .fetch_optional(&mut *tx)
                    .await?
                } else {
                    None
                }
            }
            _ => None,
        };
        report.problem(Problem::in_row("broken_reference", &table, None, id));
    }

    let named: BTreeSet<&str> = manifest
        .originals
        .iter()
        .map(|original| original.sha256.as_str())
        .collect();
    let assets: Vec<(String, String)> = sqlx::query_as("SELECT id, sha256 FROM media_asset")
        .fetch_all(&mut *tx)
        .await?;
    for (id, sha256) in assets {
        if !named.contains(sha256.as_str()) {
            report.problem(Problem::in_row(
                "asset_without_original",
                "media_asset",
                None,
                Some(id),
            ));
        }
    }

    if report.failed() {
        tx.rollback().await
    } else {
        tx.commit().await
    }
}

fn sync_dir(dir: &Path) -> io::Result<()> {
    #[cfg(unix)]
    File::open(dir)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

/// Restores the export at `source` (a directory or a ZIP) as the library at `library_dir`,
/// which must not exist yet or be an empty directory.
pub async fn restore(source: &Path, library_dir: &Path) -> RestoreReport {
    let mut report = RestoreReport::new();
    match target_is_empty(library_dir) {
        Ok(true) => {}
        Ok(false) => {
            report.problem(Problem::new("library_not_empty"));
            return report;
        }
        Err(err) => {
            report.io("looking at the library directory", err);
            return report;
        }
    }

    // Next to the target, so that the final rename stays on one file system.
    let parent = match library_dir.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.to_path_buf(),
        _ => PathBuf::from("."),
    };
    let staging = Staging {
        dir: parent.join(format!(".drawtrail-restore-{}", Uuid::now_v7())),
        keep: false,
    };
    if let Err(err) = std::fs::create_dir_all(&staging.dir) {
        report.io("creating the staging directory", err);
        return report;
    }

    let (manifest, mut report) = {
        let source = source.to_path_buf();
        let dir = staging.dir.clone();
        let staged = tokio::task::spawn_blocking(move || {
            let manifest = stage_files(&source, &dir, &mut report);
            (manifest, report)
        })
        .await;
        match staged {
            Ok(staged) => staged,
            Err(err) => {
                let mut report = RestoreReport::new();
                report.io("reading the archive", err);
                return report;
            }
        }
    };
    let Some(manifest) = manifest else {
        return report;
    };

    // Rows are checked even when files were bad: the report should name everything at once.
    let filled = match db::create_empty(&staging.dir.join(DATABASE_FILE)).await {
        Ok(pool) => {
            let filled = fill_database(&pool, &manifest, &mut report).await;
            pool.close().await;
            filled
        }
        Err(err) => Err(err),
    };
    if let Err(err) = filled {
        eprintln!("restore: database: {err}");
        report.problem(Problem::new("database"));
    }
    if report.failed() {
        return report;
    }

    // Everything is verified and on disk. Only now does the library appear.
    let placed = (|| {
        sync_dir(&staging.dir)?;
        match std::fs::remove_dir(library_dir) {
            Ok(()) => {}
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(_) => {
                // An empty directory that holds only a `.DS_Store`.
                let _ = std::fs::remove_file(library_dir.join(".DS_Store"));
                std::fs::remove_dir(library_dir)?;
            }
        }
        std::fs::rename(&staging.dir, library_dir)?;
        sync_dir(&parent)
    })();
    match placed {
        Ok(()) => {
            let mut staging = staging;
            staging.keep = true;
            report.ok = true;
        }
        Err(err) => report.io("moving the library into place", err),
    }
    report
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_two_known_shapes_of_name_are_accepted() {
        let hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert_eq!(classify("manifest.json"), Entry::Manifest);
        assert_eq!(
            classify(&format!("originals/{hash}")),
            Entry::Original(hash.to_owned())
        );
        assert_eq!(classify("originals/"), Entry::Ignored);
        assert_eq!(classify("__MACOSX/._manifest.json"), Entry::Ignored);
        for name in [
            "/etc/passwd",
            "../manifest.json",
            "originals/../../escape",
            "originals\\x",
            "C:/windows",
            "a/../b",
        ] {
            assert_eq!(classify(name), Entry::Unsafe, "{name}");
        }
        for name in [
            "originals/short",
            "export/manifest.json",
            "originals/sub/file",
            "notes.txt",
        ] {
            assert_eq!(classify(name), Entry::Unexpected, "{name}");
        }
        assert_eq!(
            classify(&format!("originals/{}", hash.to_uppercase())),
            Entry::Unexpected
        );
    }
}
