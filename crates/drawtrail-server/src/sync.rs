//! The replica side of ADR 0012: pull originals and a database snapshot from the primary,
//! verify both, and take the snapshot in one transaction.
//!
//! A pull that fails at any point leaves the previous database untouched and keeps the
//! originals it already fetched; the next pull only fetches what is still missing.

use std::{
    io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tokio::io::AsyncWriteExt;
use utoipa::ToSchema;

use crate::{
    config::ReplicaConfig,
    db::{self, SnapshotError},
    media::is_sha256,
    state::AppState,
};

/// Originals downloaded at once.
const DOWNLOADS: usize = 4;

/// Hashes asked for per request to the primary's listing.
const LIST_PAGE: u32 = 1000;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// Longest silence tolerated in the middle of a response.
const READ_TIMEOUT: Duration = Duration::from_secs(60);

/// Where a replica remembers its last pull, inside the library directory.
pub const STATE_FILE: &str = "replica-state.json";

/// How the last finished pull ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, Default)]
#[serde(rename_all = "snake_case")]
pub enum SyncOutcome {
    /// No pull has finished yet.
    #[default]
    Never,
    Ok,
    Failed,
}

/// What a running pull is doing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum SyncPhase {
    /// Asking the primary which originals exist.
    Listing,
    /// Downloading originals this copy lacks.
    Originals,
    /// Downloading and checking the database snapshot.
    Snapshot,
    /// Taking the snapshot into the local database.
    Applying,
}

/// A replica's view of its primary.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct SyncStatus {
    pub primary_url: String,
    /// Seconds between automatic pulls.
    pub interval_secs: u64,
    /// A pull is running now.
    pub in_progress: bool,
    #[schema(required = true)]
    pub phase: Option<SyncPhase>,
    /// When the last pull started, successful or not. UTC, RFC 3339.
    #[schema(required = true)]
    pub last_attempt_at: Option<String>,
    /// When this copy last became equal to the primary. UTC, RFC 3339.
    #[schema(required = true)]
    pub last_sync_at: Option<String>,
    /// How the last finished pull ended.
    pub last_sync_status: SyncOutcome,
    /// Why the last pull failed: `primary_unreachable`, `primary_error`, `original_corrupt`,
    /// `original_missing`, `snapshot_invalid`, `schema_mismatch` (the primary runs a newer
    /// version), `library_mismatch` (this copy belongs to another library), `io`, `database`.
    /// Null after a successful pull.
    #[schema(required = true)]
    pub last_error: Option<String>,
    /// Originals this copy holds, of the ones the primary has.
    pub originals_present: u64,
    /// Originals the primary has.
    pub originals_expected: u64,
}

/// The part of the status that survives a restart.
#[derive(Debug, Default, Serialize, Deserialize)]
struct Saved {
    last_attempt_at: Option<String>,
    last_sync_at: Option<String>,
    #[serde(default)]
    last_sync_status: SyncOutcome,
    last_error: Option<String>,
    originals_present: u64,
    originals_expected: u64,
    #[serde(default)]
    applied: Option<Applied>,
}

/// The last snapshot this copy took: the primary's revision it came from, and this database's
/// own revision just after. While both still hold, a new snapshot would change nothing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Applied {
    primary: String,
    local: String,
}

/// Why a pull stopped. The code is what the API reports.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SyncError {
    pub code: &'static str,
}

impl SyncError {
    const fn new(code: &'static str) -> Self {
        Self { code }
    }

    /// Logs the cause and keeps the code.
    fn logged(code: &'static str, cause: impl std::fmt::Display) -> Self {
        eprintln!("sync: {code}: {cause}");
        Self { code }
    }
}

impl From<io::Error> for SyncError {
    fn from(err: io::Error) -> Self {
        Self::logged("io", err)
    }
}

impl From<sqlx::Error> for SyncError {
    fn from(err: sqlx::Error) -> Self {
        Self::logged("database", err)
    }
}

impl From<reqwest::Error> for SyncError {
    fn from(err: reqwest::Error) -> Self {
        // The URL is the family's own host name; keep it out of the log.
        let err = err.without_url();
        if err.is_status() || err.is_decode() {
            Self::logged("primary_error", err)
        } else {
            Self::logged("primary_unreachable", err)
        }
    }
}

#[derive(Debug, Deserialize)]
struct Revision {
    revision: String,
}

#[derive(Debug, Deserialize)]
struct OriginalsPage {
    items: Vec<ListedOriginal>,
    next_after: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ListedOriginal {
    sha256: String,
    size_bytes: u64,
}

/// Removes a temporary file when the pull is over, however it ends.
struct TempFile(PathBuf);

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[derive(Debug)]
pub struct Replica {
    config: ReplicaConfig,
    client: reqwest::Client,
    state_file: PathBuf,
    status: Mutex<SyncStatus>,
    /// See [`Applied`]; kept in the state file.
    applied: Mutex<Option<Applied>>,
    /// One pull at a time.
    pulling: tokio::sync::Mutex<()>,
}

impl Replica {
    /// `db` is the local database, used for the counts shown before the first pull.
    pub async fn new(
        library_dir: &Path,
        config: ReplicaConfig,
        db: &SqlitePool,
    ) -> Result<Self, io::Error> {
        // The process-wide TLS provider; an error only means it is installed already.
        let _ = rustls::crypto::ring::default_provider().install_default();
        let mut builder = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .read_timeout(READ_TIMEOUT)
            // Never forward credentials across redirects (e.g., to an Access login page).
            .redirect(reqwest::redirect::Policy::none());
        if let Some(ref token) = config.cf_access_token {
            if !config.primary_url.starts_with("https://") && !is_loopback_url(&config.primary_url)
            {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "cf_access_token requires https primary_url",
                ));
            }
            let mut headers = reqwest::header::HeaderMap::new();
            let id = reqwest::header::HeaderValue::from_str(&token.client_id).map_err(|_| {
                io::Error::new(io::ErrorKind::InvalidInput, "invalid access header value")
            })?;
            let mut secret =
                reqwest::header::HeaderValue::from_str(&token.client_secret).map_err(|_| {
                    io::Error::new(io::ErrorKind::InvalidInput, "invalid access header value")
                })?;
            secret.set_sensitive(true);
            headers.insert("cf-access-client-id", id);
            headers.insert("cf-access-client-secret", secret);
            builder = builder.default_headers(headers);
        }
        let client = builder.build().map_err(io::Error::other)?;
        let state_file = library_dir.join(STATE_FILE);
        let saved = match std::fs::read(&state_file) {
            Ok(bytes) => serde_json::from_slice::<Saved>(&bytes).ok(),
            Err(_) => None,
        };
        let saved = match saved {
            Some(saved) => saved,
            None => {
                let local = db::referenced_originals(db)
                    .await
                    .map_err(io::Error::other)?
                    .len() as u64;
                Saved {
                    originals_present: local,
                    originals_expected: local,
                    ..Saved::default()
                }
            }
        };
        let applied = Mutex::new(saved.applied);
        let status = SyncStatus {
            primary_url: config.primary_url.clone(),
            interval_secs: config.interval.as_secs(),
            in_progress: false,
            phase: None,
            last_attempt_at: saved.last_attempt_at,
            last_sync_at: saved.last_sync_at,
            last_sync_status: saved.last_sync_status,
            last_error: saved.last_error,
            originals_present: saved.originals_present,
            originals_expected: saved.originals_expected,
        };
        Ok(Self {
            config,
            client,
            state_file,
            status: Mutex::new(status),
            applied,
            pulling: tokio::sync::Mutex::new(()),
        })
    }

    pub fn status(&self) -> SyncStatus {
        self.status.lock().expect("status lock").clone()
    }

    pub const fn interval(&self) -> Duration {
        self.config.interval
    }

    fn update(&self, change: impl FnOnce(&mut SyncStatus)) {
        change(&mut self.status.lock().expect("status lock"));
    }

    /// Writes the lasting part of the status next to the database. Best effort: the file
    /// only feeds the status shown after a restart.
    fn save(&self) {
        let status = self.status();
        let saved = Saved {
            last_attempt_at: status.last_attempt_at,
            last_sync_at: status.last_sync_at,
            last_sync_status: status.last_sync_status,
            last_error: status.last_error,
            originals_present: status.originals_present,
            originals_expected: status.originals_expected,
            applied: self.applied.lock().expect("applied lock").clone(),
        };
        let partial = self.state_file.with_extension("json.partial");
        let written = serde_json::to_vec_pretty(&saved)
            .map_err(io::Error::other)
            .and_then(|json| std::fs::write(&partial, json))
            .and_then(|()| std::fs::rename(&partial, &self.state_file));
        if let Err(err) = written {
            eprintln!("sync: could not save the replica state: {err}");
        }
    }

    /// Pulls once and returns the status afterwards. A second caller waits for the first.
    pub async fn pull(&self, state: &AppState) -> SyncStatus {
        let _one_at_a_time = self.pulling.lock().await;
        let started = db::now(&state.db).await.ok();
        self.update(|status| {
            status.in_progress = true;
            status.phase = Some(SyncPhase::Listing);
            status.last_attempt_at = started;
        });
        let result = self.run(state).await;
        let finished = db::now(&state.db).await.ok();
        self.update(|status| {
            status.in_progress = false;
            status.phase = None;
            match result {
                Ok(()) => {
                    status.last_sync_status = SyncOutcome::Ok;
                    status.last_sync_at = finished;
                    status.last_error = None;
                }
                Err(err) => {
                    status.last_sync_status = SyncOutcome::Failed;
                    status.last_error = Some(err.code.to_owned());
                }
            }
        });
        self.save();
        self.status()
    }

    async fn run(&self, state: &AppState) -> Result<(), SyncError> {
        // 1. Originals first: they are most of the bytes, they never change, and every one
        //    that arrives is kept whatever happens later.
        let listed = self.list_originals().await?;
        let missing = missing_from(state, listed.clone()).await?;
        self.update(|status| {
            status.originals_expected = listed.len() as u64;
            status.originals_present = (listed.len() - missing.len()) as u64;
            status.phase = Some(SyncPhase::Originals);
        });
        self.fetch_all(state, missing).await?;

        // 2. Nothing changed on the primary since the last snapshot, and nothing here either:
        //    the copy is equal already, and the primary is spared a whole-database copy. An
        //    older primary without the revision answers 404 and is pulled from as before.
        let revision = self.primary_revision().await?;
        if let Some(primary) = &revision {
            let local = db::revision(&state.db).await?;
            let applied = self.applied.lock().expect("applied lock").clone();
            if applied.is_some_and(|applied| applied.primary == *primary && applied.local == local)
            {
                return Ok(());
            }
        }

        // 3. The snapshot, checked in staging before it touches anything.
        self.update(|status| status.phase = Some(SyncPhase::Snapshot));
        let snapshot = TempFile(state.media.staging_path(".snapshot.sqlite"));
        self.download_snapshot(&snapshot.0).await?;
        let info = db::prepare_snapshot(&snapshot.0)
            .await
            .map_err(|err| match err {
                SnapshotError::Invalid => SyncError::new("snapshot_invalid"),
                SnapshotError::TooNew => SyncError::new("schema_mismatch"),
                SnapshotError::Database(err) => err.into(),
            })?;
        // Another library's rows never replace this one's. A copy nobody has used yet takes
        // the primary's identity with its first snapshot.
        if info.library_id != db::library_id(&state.db).await?
            && !db::is_pristine(&state.db).await?
        {
            return Err(SyncError::new("library_mismatch"));
        }

        // 4. Whatever was imported on the primary between the listing and the snapshot: no
        //    row may arrive before its bytes.
        let expected = info.originals.len() as u64;
        let listed = info
            .originals
            .into_iter()
            .map(|(sha256, size)| (sha256, u64::try_from(size).unwrap_or(0)))
            .collect();
        let late = missing_from(state, listed).await?;
        self.update(|status| {
            status.originals_expected = expected;
            status.originals_present = expected - late.len() as u64;
        });
        self.fetch_all(state, late).await?;

        // 5. One transaction: the old library or the new one, never a mixture.
        self.update(|status| status.phase = Some(SyncPhase::Applying));
        let path = snapshot
            .0
            .to_str()
            .ok_or_else(|| SyncError::new("io"))?
            .to_owned();
        db::replace_from_snapshot(&state.db, &path).await?;
        // The revision was read before the snapshot was taken: a change in between makes the
        // next pull take another snapshot, never miss one.
        let applied = match revision {
            Some(primary) => Some(Applied {
                primary,
                local: db::revision(&state.db).await?,
            }),
            None => None,
        };
        *self.applied.lock().expect("applied lock") = applied;
        Ok(())
    }

    /// The primary's revision, or nothing from a primary too old to have one.
    async fn primary_revision(&self) -> Result<Option<String>, SyncError> {
        let url = format!("{}/api/sync/revision", self.config.primary_url);
        let response = self.client.get(url).timeout(READ_TIMEOUT).send().await?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let body = ensure_ok(response)?.bytes().await?;
        let revision: Revision =
            serde_json::from_slice(&body).map_err(|err| SyncError::logged("primary_error", err))?;
        Ok(Some(revision.revision))
    }

    /// Every original of the primary, read page by page.
    async fn list_originals(&self) -> Result<Vec<(String, u64)>, SyncError> {
        let mut all = Vec::new();
        let mut after = String::new();
        loop {
            let url = format!(
                "{}/api/sync/originals?limit={LIST_PAGE}&after={after}",
                self.config.primary_url
            );
            let response = self.client.get(url).timeout(READ_TIMEOUT).send().await?;
            let body = ensure_ok(response)?.bytes().await?;
            let page: OriginalsPage = serde_json::from_slice(&body)
                .map_err(|err| SyncError::logged("primary_error", err))?;
            for item in page.items {
                // A hash becomes a file name; nothing else is accepted as one.
                if !is_sha256(&item.sha256) {
                    return Err(SyncError::new("primary_error"));
                }
                all.push((item.sha256, item.size_bytes));
            }
            match page.next_after {
                Some(next) if is_sha256(&next) && next > after => after = next,
                Some(_) => return Err(SyncError::new("primary_error")),
                None => return Ok(all),
            }
        }
    }

    async fn fetch_all(
        &self,
        state: &AppState,
        missing: Vec<(String, u64)>,
    ) -> Result<(), SyncError> {
        // After a failure no further download starts, but the ones under way finish: each
        // either commits a verified file or cleans up after itself.
        let failure: Mutex<Option<SyncError>> = Mutex::new(None);
        futures_util::stream::iter(missing)
            .for_each_concurrent(DOWNLOADS, |(sha256, size)| {
                let failure = &failure;
                async move {
                    if failure.lock().expect("failure lock").is_some() {
                        return;
                    }
                    match self.fetch_original(state, &sha256, size).await {
                        Ok(()) => self.update(|status| status.originals_present += 1),
                        Err(err) => {
                            failure.lock().expect("failure lock").get_or_insert(err);
                        }
                    }
                }
            })
            .await;
        match failure.into_inner().expect("failure lock") {
            Some(err) => Err(err),
            None => Ok(()),
        }
    }

    /// Downloads one original into staging and commits it only if its bytes hash to its name.
    async fn fetch_original(
        &self,
        state: &AppState,
        sha256: &str,
        size: u64,
    ) -> Result<(), SyncError> {
        let url = format!("{}/api/media/{sha256}/original", self.config.primary_url);
        let mut response = self.client.get(url).send().await?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            // Removed on the primary since it was listed; the next pull lists afresh.
            return Err(SyncError::new("original_missing"));
        }
        if !response.status().is_success() {
            return Err(SyncError::new("primary_error"));
        }
        let mut writer = state.media.begin().await?;
        let mut received = 0u64;
        while let Some(chunk) = response.chunk().await? {
            received += chunk.len() as u64;
            if received > size {
                return Err(SyncError::new("original_corrupt"));
            }
            writer.write(&chunk).await?;
        }
        let staged = writer.finish().await?;
        if staged.sha256 != sha256 || staged.size != size {
            // Dropping the staged file removes it.
            return Err(SyncError::new("original_corrupt"));
        }
        state.media.commit(staged).await?;
        Ok(())
    }

    async fn download_snapshot(&self, path: &Path) -> Result<(), SyncError> {
        let url = format!("{}/api/sync/snapshot", self.config.primary_url);
        let mut response = ensure_ok(self.client.get(url).send().await?)?;
        let mut file = tokio::fs::File::create(path).await?;
        while let Some(chunk) = response.chunk().await? {
            file.write_all(&chunk).await?;
        }
        file.flush().await?;
        file.sync_all().await?;
        Ok(())
    }
}

/// Ensures the primary responded with 2xx (rejects 3xx login redirects as well as 4xx/5xx).
fn ensure_ok(response: reqwest::Response) -> Result<reqwest::Response, SyncError> {
    if response.status().is_success() {
        Ok(response)
    } else {
        Err(SyncError::new("primary_error"))
    }
}

fn is_loopback_url(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("http://") else {
        return false;
    };
    let authority = rest.split('/').next().unwrap_or(rest);
    crate::hosts::is_loopback_bind_addr(authority)
}

/// The listed originals this copy does not hold yet.
async fn missing_from(
    state: &AppState,
    listed: Vec<(String, u64)>,
) -> Result<Vec<(String, u64)>, SyncError> {
    let mut missing = Vec::new();
    for (sha256, size) in listed {
        if !is_sha256(&sha256) {
            return Err(SyncError::new("snapshot_invalid"));
        }
        if !tokio::fs::try_exists(state.media.original_path(&sha256)).await? {
            missing.push((sha256, size));
        }
    }
    Ok(missing)
}

/// Pulls at start and then on the replica's interval, for as long as the server runs.
/// Returns nothing for a primary.
pub fn spawn_timer(state: AppState) -> Option<tokio::task::JoinHandle<()>> {
    let replica: Arc<Replica> = state.replica.clone()?;
    Some(tokio::spawn(async move {
        let mut last = None;
        loop {
            let status = replica.pull(&state).await;
            // A primary that is switched off fails every pull; say so once, not every time.
            let outcome = (status.last_sync_status, status.last_error);
            if last.as_ref() != Some(&outcome) {
                match &outcome.1 {
                    None => println!("sync: this copy is up to date with the primary"),
                    Some(code) => eprintln!("sync: pull failed: {code}"),
                }
                last = Some(outcome);
            }
            tokio::time::sleep(replica.interval()).await;
        }
    }))
}
