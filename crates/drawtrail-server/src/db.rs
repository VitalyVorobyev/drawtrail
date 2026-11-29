//! SQLite database: connection, migrations and first-start bootstrap.

use std::{path::Path, time::Duration};

use sqlx::{
    SqliteConnection, SqlitePool,
    migrate::Migrator,
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
};
use uuid::Uuid;

/// Version of the library schema, stored in the `library` row.
pub const SCHEMA_VERSION: i64 = 2;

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
