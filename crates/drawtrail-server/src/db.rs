//! SQLite database: connection, migrations and first-start bootstrap.

use std::{path::Path, time::Duration};

use sqlx::{
    SqliteConnection, SqlitePool,
    migrate::Migrator,
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
};
use uuid::Uuid;

/// Version of the library schema, stored in the `library` row.
pub const SCHEMA_VERSION: i64 = 4;

const DEFAULT_LIBRARY_NAME: &str = "DrawTrail";
const DEFAULT_PROFILE_NAME: &str = "Family";

static MIGRATOR: Migrator = sqlx::migrate!("./migrations");

// Timestamps are written by SQLite as `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`, the form the
// column defaults use. Statements are literals (sqlx accepts no built strings), so the
// expression is repeated where needed.

/// Records that `profile` changed an artwork (or something that belongs to it) just now.
pub async fn touch_artwork(
    connection: &mut SqliteConnection,
    artwork_id: &str,
    profile: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE artwork SET updated_by = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') \
         WHERE id = ?2",
    )
    .bind(profile)
    .bind(artwork_id)
    .execute(connection)
    .await?;
    Ok(())
}

/// A new UUIDv7, as stored in every `id` column.
pub fn new_id() -> String {
    Uuid::now_v7().to_string()
}

/// Opens (creating if needed) the database, applies migrations and makes sure the library row
/// and one profile exist.
pub async fn open(path: &Path) -> Result<SqlitePool, sqlx::Error> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Full)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5));
    let pool = SqlitePoolOptions::new()
        .max_connections(4)
        .connect_with(options)
        .await?;
    MIGRATOR.run(&pool).await.map_err(sqlx::Error::from)?;
    bootstrap(&pool).await?;
    Ok(pool)
}

async fn bootstrap(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    let libraries: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM library")
        .fetch_one(&mut *tx)
        .await?;
    if libraries == 0 {
        sqlx::query("INSERT INTO library (id, name, schema_version) VALUES (?1, ?2, ?3)")
            .bind(new_id())
            .bind(DEFAULT_LIBRARY_NAME)
            .bind(SCHEMA_VERSION)
            .execute(&mut *tx)
            .await?;
    } else {
        sqlx::query("UPDATE library SET schema_version = ?1 WHERE schema_version <> ?1")
            .bind(SCHEMA_VERSION)
            .execute(&mut *tx)
            .await?;
    }
    let profiles: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM profile")
        .fetch_one(&mut *tx)
        .await?;
    if profiles == 0 {
        sqlx::query("INSERT INTO profile (id, display_name, kind) VALUES (?1, ?2, 'adult')")
            .bind(new_id())
            .bind(DEFAULT_PROFILE_NAME)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await
}

/// The profile used when a request names none: the first one created.
pub async fn default_profile_id(pool: &SqlitePool) -> Result<String, sqlx::Error> {
    sqlx::query_scalar("SELECT id FROM profile ORDER BY id LIMIT 1")
        .fetch_one(pool)
        .await
}

pub async fn profile_exists(pool: &SqlitePool, id: &str) -> Result<bool, sqlx::Error> {
    let found: Option<i64> = sqlx::query_scalar("SELECT 1 FROM profile WHERE id = ?1")
        .bind(id)
        .fetch_optional(pool)
        .await?;
    Ok(found.is_some())
}

/// Tables holding what the family made, parents before children. A migration that adds a
/// table adds it here; export, restore and the replica all work from this list (a test
/// compares it with the schema).
pub const CONTENT_TABLES: [&str; 10] = [
    "profile",
    "artwork",
    "page",
    "media_asset",
    "story",
    "story_revision",
    "comment",
    "favorite",
    "tag",
    "artwork_tag",
];

/// Profile columns that never leave the library: not in an export, not in a replica's snapshot.
pub const SECRET_PROFILE_COLUMNS: [&str; 1] = ["pin_hash"];

/// Empties the secret columns of every profile on `connection`, overwriting the old bytes
/// in the file instead of leaving them in free space.
async fn clear_secrets(connection: &mut SqliteConnection, schema: &str) -> Result<(), sqlx::Error> {
    sqlx::raw_sql("PRAGMA secure_delete = ON")
        .execute(&mut *connection)
        .await?;
    for column in SECRET_PROFILE_COLUMNS {
        // Names from the constant above, never from a request.
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "UPDATE {schema}.profile SET \"{column}\" = NULL WHERE \"{column}\" IS NOT NULL"
        )))
        .execute(&mut *connection)
        .await?;
    }
    Ok(())
}

/// Takes the secrets out of a snapshot file made for a replica (`VACUUM INTO`): the copy only,
/// never the live database.
pub async fn clear_snapshot_secrets(path: &Path) -> Result<(), sqlx::Error> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .journal_mode(SqliteJournalMode::Delete)
        .synchronous(SqliteSynchronous::Full);
    let mut connection = sqlx::ConnectOptions::connect(&options).await?;
    let result = clear_secrets(&mut connection, "main").await;
    sqlx::Connection::close(connection).await?;
    result
}

/// The current time in the form every timestamp column uses.
pub async fn now(pool: &SqlitePool) -> Result<String, sqlx::Error> {
    sqlx::query_scalar("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')")
        .fetch_one(pool)
        .await
}

/// An opaque value that changes whenever a row of `library` or of a content table is inserted,
/// updated or deleted (migration 0004: triggers bump a counter in the writing transaction).
///
/// Cheaper signals were considered and rejected: `PRAGMA data_version` is per connection and
/// starts again with every process; counts and largest row IDs miss updates and a delete
/// followed by an insert; `updated_at` columns miss deletes and the tables that have none.
pub async fn revision(pool: &SqlitePool) -> Result<String, sqlx::Error> {
    let (epoch, counter): (String, i64) =
        sqlx::query_as("SELECT epoch, counter FROM library_revision WHERE id = 1")
            .fetch_one(pool)
            .await?;
    Ok(format!("{SCHEMA_VERSION}.{epoch}.{counter}"))
}

/// Starts a new line of revisions. A primary does this at every start: a database put back
/// from a backup (an update rolled back) counts up again from an older value, and must not
/// repeat a revision a replica already took with other rows. The cost is one full pull per
/// restart of the primary. A replica keeps its epoch, so its own restart costs nothing.
pub async fn renew_revision_epoch(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE library_revision SET epoch = lower(hex(randomblob(16))) WHERE id = 1")
        .execute(pool)
        .await?;
    Ok(())
}

/// Opens an existing database for reading only: nothing is created, migrated or written.
/// Safe next to a running server. For the command-line tools.
pub async fn open_read_only(path: &Path) -> Result<SqlitePool, sqlx::Error> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .read_only(true)
        .busy_timeout(Duration::from_secs(5));
    SqlitePoolOptions::new()
        .max_connections(2)
        .connect_with(options)
        .await
}

/// Creates a database with the current schema and no rows at all, for a restore to fill.
/// Foreign keys are not enforced on this connection: the restore checks every reference
/// itself so that it can report each broken one.
pub async fn create_empty(path: &Path) -> Result<SqlitePool, sqlx::Error> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Delete)
        .synchronous(SqliteSynchronous::Full)
        .foreign_keys(false);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await?;
    MIGRATOR.run(&pool).await.map_err(sqlx::Error::from)?;
    Ok(pool)
}

/// Column names of a table of the main schema, in declaration order.
pub async fn table_columns(
    connection: &mut SqliteConnection,
    table: &str,
) -> Result<Vec<String>, sqlx::Error> {
    sqlx::query_scalar("SELECT name FROM pragma_table_info(?1) ORDER BY cid")
        .bind(table)
        .fetch_all(connection)
        .await
}

pub async fn library_id(pool: &SqlitePool) -> Result<String, sqlx::Error> {
    sqlx::query_scalar("SELECT id FROM library")
        .fetch_one(pool)
        .await
}

/// True for a library nobody has used yet: nothing but what the first start creates.
/// Only such a library may take on another library's identity (ADR 0012).
pub async fn is_pristine(pool: &SqlitePool) -> Result<bool, sqlx::Error> {
    let rows: i64 = sqlx::query_scalar(
        "SELECT (SELECT COUNT(*) FROM artwork) + (SELECT COUNT(*) FROM page) \
              + (SELECT COUNT(*) FROM media_asset) + (SELECT COUNT(*) FROM story) \
              + (SELECT COUNT(*) FROM comment) + (SELECT COUNT(*) FROM tag) \
              + (SELECT COUNT(*) FROM favorite) \
              + (SELECT MAX(COUNT(*) - 1, 0) FROM profile)",
    )
    .fetch_one(pool)
    .await?;
    Ok(rows == 0)
}

/// Every distinct original a database refers to, with its size, ordered by hash.
pub async fn referenced_originals(pool: &SqlitePool) -> Result<Vec<(String, i64)>, sqlx::Error> {
    sqlx::query_as(
        "SELECT sha256, MAX(size_bytes) FROM media_asset GROUP BY sha256 ORDER BY sha256",
    )
    .fetch_all(pool)
    .await
}

/// What a replica needs to know about a snapshot before it takes it.
#[derive(Debug)]
pub struct SnapshotInfo {
    pub library_id: String,
    /// Every original the snapshot refers to, with its size.
    pub originals: Vec<(String, i64)>,
}

#[derive(Debug)]
pub enum SnapshotError {
    /// Not a sound DrawTrail database.
    Invalid,
    /// Written by a newer server than this one.
    TooNew,
    Database(sqlx::Error),
}

impl From<sqlx::Error> for SnapshotError {
    fn from(err: sqlx::Error) -> Self {
        Self::Database(err)
    }
}

/// Checks a downloaded snapshot file and brings it to this server's schema: integrity,
/// migrations (a snapshot from an older primary is upgraded; one from a newer primary is
/// refused), foreign keys. Leaves a single closed file.
pub async fn prepare_snapshot(path: &Path) -> Result<SnapshotInfo, SnapshotError> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .journal_mode(SqliteJournalMode::Delete)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5));
    // A file that is not a database fails here or at the first statement.
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .map_err(|_| SnapshotError::Invalid)?;
    let result = inspect_snapshot(&pool).await;
    pool.close().await;
    result
}

async fn inspect_snapshot(pool: &SqlitePool) -> Result<SnapshotInfo, SnapshotError> {
    let integrity: Vec<String> = sqlx::query_scalar("PRAGMA integrity_check")
        .fetch_all(pool)
        .await
        .map_err(|_| SnapshotError::Invalid)?;
    if integrity != ["ok"] {
        return Err(SnapshotError::Invalid);
    }
    match MIGRATOR.run(pool).await {
        Ok(()) => {}
        Err(sqlx::migrate::MigrateError::VersionMissing(_)) => return Err(SnapshotError::TooNew),
        Err(_) => return Err(SnapshotError::Invalid),
    }
    let broken = sqlx::query("PRAGMA foreign_key_check")
        .fetch_all(pool)
        .await?;
    if !broken.is_empty() {
        return Err(SnapshotError::Invalid);
    }
    sqlx::query("UPDATE library SET schema_version = ?1 WHERE schema_version <> ?1")
        .bind(SCHEMA_VERSION)
        .execute(pool)
        .await?;
    let library_id: Option<String> = sqlx::query_scalar("SELECT id FROM library")
        .fetch_optional(pool)
        .await?;
    Ok(SnapshotInfo {
        library_id: library_id.ok_or(SnapshotError::Invalid)?,
        originals: referenced_originals(pool).await?,
    })
}

/// Replaces every row of this database with the rows of a prepared snapshot, in one
/// transaction: readers see the old library or the new one, never a mixture, and a failure
/// or a crash at any point leaves the old one (ADR 0012, Outcome).
pub async fn replace_from_snapshot(pool: &SqlitePool, snapshot: &str) -> Result<(), sqlx::Error> {
    // Its own connection, closed afterwards: an attached database must not return to the pool.
    let mut connection = pool.acquire().await?.detach();
    let result = replace_rows(&mut connection, snapshot).await;
    // Closing without a commit rolls back.
    let _ = sqlx::Connection::close(connection).await;
    result
}

async fn replace_rows(
    connection: &mut SqliteConnection,
    snapshot: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query("ATTACH DATABASE ?1 AS incoming")
        .bind(snapshot)
        .execute(&mut *connection)
        .await?;
    sqlx::raw_sql("BEGIN IMMEDIATE")
        .execute(&mut *connection)
        .await?;
    // Artworks and pages refer to each other; references are checked at commit.
    sqlx::raw_sql("PRAGMA defer_foreign_keys = ON")
        .execute(&mut *connection)
        .await?;
    let tables: Vec<&str> = std::iter::once("library").chain(CONTENT_TABLES).collect();
    for table in tables.iter().rev() {
        sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM main.\"{table}\"")))
            .execute(&mut *connection)
            .await?;
    }
    for table in &tables {
        let columns = table_columns(connection, table)
            .await?
            .iter()
            .map(|column| format!("\"{column}\""))
            .collect::<Vec<_>>()
            .join(", ");
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "INSERT INTO main.\"{table}\" ({columns}) SELECT {columns} FROM incoming.\"{table}\""
        )))
        .execute(&mut *connection)
        .await?;
    }
    // PIN hashes never live on a replica, even when an older primary still sends them, and
    // those taken before this rule are gone after the next pull.
    clear_secrets(connection, "main").await?;
    sqlx::raw_sql("COMMIT").execute(&mut *connection).await?;
    sqlx::raw_sql("DETACH DATABASE incoming")
        .execute(&mut *connection)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_content_table_list_matches_the_schema() {
        let dir = tempfile::tempdir().unwrap();
        let pool = open(&dir.path().join("test.sqlite")).await.unwrap();
        let mut in_schema: Vec<String> = sqlx::query_scalar(
            "SELECT name FROM sqlite_master WHERE type = 'table' \
             AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_sqlx_%' \
             AND name NOT IN ('library', 'library_revision')",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        in_schema.sort();
        let mut listed: Vec<String> = CONTENT_TABLES.iter().map(|t| (*t).to_owned()).collect();
        listed.sort();
        assert_eq!(listed, in_schema, "add new tables to CONTENT_TABLES");
        assert!(is_pristine(&pool).await.unwrap());
    }

    /// A replicated table without its triggers would change without moving the revision, and
    /// a replica would never fetch the change.
    #[tokio::test]
    async fn every_replicated_table_moves_the_revision() {
        let dir = tempfile::tempdir().unwrap();
        let pool = open(&dir.path().join("test.sqlite")).await.unwrap();
        let triggers: Vec<(String, String)> = sqlx::query_as(
            "SELECT tbl_name, sql FROM sqlite_master WHERE type = 'trigger' \
             AND sql LIKE '%UPDATE library_revision SET counter = counter + 1%'",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        for table in std::iter::once("library").chain(CONTENT_TABLES) {
            for event in ["INSERT", "UPDATE", "DELETE"] {
                let found = triggers.iter().any(|(on, sql)| {
                    on == table && sql.contains(&format!("AFTER {event} ON \"{table}\""))
                });
                assert!(
                    found,
                    "{table} has no {event} trigger for library_revision: add one in a migration"
                );
            }
        }
    }
}
