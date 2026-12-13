//! Replication (ADR 0012). A primary offers a database snapshot and the list of its
//! originals; a replica reports its state, pulls on demand and refuses every write.

use axum::{
    Json,
    body::Body,
    extract::{Query, Request, State, rejection::QueryRejection},
    http::{
        HeaderMap, HeaderValue, Method, StatusCode,
        header::{CACHE_CONTROL, CONTENT_LENGTH, CONTENT_TYPE},
    },
    middleware::Next,
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use tokio::fs::File;
use tokio_util::io::ReaderStream;
use utoipa::{IntoParams, ToSchema};

use super::{conflict, media::FileBytes};
use crate::{
    db,
    error::{ApiError, ErrorBody},
    media::is_sha256,
    state::AppState,
    sync::SyncStatus,
};

const DEFAULT_PAGE: u32 = 1000;
const MAX_PAGE: u32 = 5000;

/// The one writing request a replica accepts: it changes the copy, not the library.
const PULL_PATH: &str = "/sync/pull";

/// Refuses every request that could change the library when this server is a replica.
/// Decided by method alone, so an endpoint added later is covered without thinking of it.
/// Exempt: the pull itself, and checking a PIN, which changes nothing.
pub async fn refuse_writes_on_replica(
    State(state): State<AppState>,
    request: Request,
    next: Next,
) -> Response {
    let reads = matches!(
        *request.method(),
        Method::GET | Method::HEAD | Method::OPTIONS
    );
    if state.replica.is_some() && !reads {
        let path = request.uri().path();
        let path = path.strip_prefix("/api").unwrap_or(path);
        let exempt =
            path == PULL_PATH || (path.starts_with("/profiles/") && path.ends_with("/verify-pin"));
        if !exempt {
            return conflict("read_only_replica").into_response();
        }
    }
    next.run(request).await
}

#[utoipa::path(
    get,
    path = "/api/sync/snapshot",
    responses(
        (status = 200, description = "A consistent copy of the database as one SQLite file, taken at the moment of the request. PIN hashes are emptied in the copy", content_type = "application/vnd.sqlite3", body = FileBytes),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn get_snapshot(State(state): State<AppState>) -> Result<Response, ApiError> {
    let path = state.media.staging_path(".snapshot.sqlite");
    let target = path
        .to_str()
        .ok_or_else(|| ApiError::internal("snapshot", "the library path is not UTF-8"))?;
    // `VACUUM INTO` reads inside one transaction: writers carry on, and the copy is the
    // database as it was at one instant.
    let made = match sqlx::query("VACUUM INTO ?1")
        .bind(target)
        .execute(&state.db)
        .await
    {
        // A replica has no use for PIN hashes, and nothing secret travels.
        Ok(_) => db::clear_snapshot_secrets(&path).await,
        Err(err) => Err(err),
    };
    let file = match made {
        Ok(()) => File::open(&path).await,
        Err(err) => {
            let _ = tokio::fs::remove_file(&path).await;
            return Err(err.into());
        }
    };
    // The open file outlives its name: nothing is left in staging however the download ends.
    let _ = tokio::fs::remove_file(&path).await;
    let file = file?;
    let mut headers = HeaderMap::new();
    headers.insert(
        CONTENT_TYPE,
        HeaderValue::from_static("application/vnd.sqlite3"),
    );
    headers.insert(
        CONTENT_LENGTH,
        HeaderValue::from(file.metadata().await?.len()),
    );
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok((headers, Body::from_stream(ReaderStream::new(file))).into_response())
}

/// Where the library stands, for a replica to tell whether anything changed.
#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct SyncRevision {
    /// Opaque. Equal values mean equal rows; any change to the library gives a new value.
    pub revision: String,
}

#[utoipa::path(
    get,
    path = "/api/sync/revision",
    responses(
        (status = 200, description = "The library's current revision. Cheap: a replica asks this before it downloads a snapshot", body = SyncRevision),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn get_revision(State(state): State<AppState>) -> Result<Json<SyncRevision>, ApiError> {
    Ok(Json(SyncRevision {
        revision: db::revision(&state.db).await?,
    }))
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct OriginalsQuery {
    /// `next_after` of the previous page: only hashes greater than this are returned.
    pub after: Option<String>,
    /// Page size, 1 to 5000. Default 1000.
    pub limit: Option<u32>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct SyncOriginal {
    /// SHA-256 of the file, lowercase hex. Fetch it at `/api/media/{sha256}/original`.
    pub sha256: String,
    pub size_bytes: u64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct SyncOriginals {
    /// Ordered by hash.
    pub items: Vec<SyncOriginal>,
    /// Pass as `after` for the next page; null on the last page.
    #[schema(required = true)]
    pub next_after: Option<String>,
    /// Distinct originals in the library.
    pub total: u64,
}

#[utoipa::path(
    get,
    path = "/api/sync/originals",
    params(OriginalsQuery),
    responses(
        (status = 200, description = "Every distinct file the library refers to, a page at a time", body = SyncOriginals),
        (status = 400, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn list_originals(
    State(state): State<AppState>,
    query: Result<Query<OriginalsQuery>, QueryRejection>,
) -> Result<Json<SyncOriginals>, ApiError> {
    let Query(query) = query.map_err(|_| ApiError::invalid("query"))?;
    let after = query.after.filter(|after| !after.is_empty());
    if after.as_deref().is_some_and(|after| !is_sha256(after)) {
        return Err(ApiError::invalid("after"));
    }
    let limit = match query.limit {
        None => DEFAULT_PAGE,
        Some(limit) if (1..=MAX_PAGE).contains(&limit) => limit,
        Some(_) => return Err(ApiError::invalid("limit")),
    };
    let mut rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT sha256, MAX(size_bytes) FROM media_asset WHERE sha256 > ?1 \
         GROUP BY sha256 ORDER BY sha256 LIMIT ?2",
    )
    .bind(after.unwrap_or_default())
    .bind(i64::from(limit) + 1)
    .fetch_all(&state.db)
    .await?;
    let total: i64 = sqlx::query_scalar("SELECT COUNT(DISTINCT sha256) FROM media_asset")
        .fetch_one(&state.db)
        .await?;
    let more = rows.len() > limit as usize;
    rows.truncate(limit as usize);
    Ok(Json(SyncOriginals {
        next_after: more
            .then(|| rows.last().map(|(sha256, _)| sha256.clone()))
            .flatten(),
        items: rows
            .into_iter()
            .map(|(sha256, size)| SyncOriginal {
                sha256,
                size_bytes: u64::try_from(size).unwrap_or(0),
            })
            .collect(),
        total: u64::try_from(total).unwrap_or(0),
    }))
}

#[utoipa::path(
    get,
    path = "/api/sync/status",
    responses(
        (status = 200, description = "This replica's view of its primary", body = SyncStatus),
        (status = 409, description = "`not_a_replica`: this server is the primary", body = ErrorBody)
    )
)]
pub async fn get_status(State(state): State<AppState>) -> Result<Json<SyncStatus>, ApiError> {
    let replica = state.replica.as_ref().ok_or(conflict("not_a_replica"))?;
    Ok(Json(replica.status()))
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct PullQuery {
    /// `true` answers only when the pull has finished, with its outcome.
    pub wait: Option<bool>,
}

#[utoipa::path(
    post,
    path = "/api/sync/pull",
    params(PullQuery),
    responses(
        (status = 200, description = "With `wait=true`: the pull has finished; `last_sync_status` and `last_error` say how", body = SyncStatus),
        (status = 202, description = "A pull is running (started now, or already under way)", body = SyncStatus),
        (status = 400, body = ErrorBody),
        (status = 409, description = "`not_a_replica`: this server is the primary", body = ErrorBody)
    )
)]
pub async fn pull(
    State(state): State<AppState>,
    query: Result<Query<PullQuery>, QueryRejection>,
) -> Result<Response, ApiError> {
    let Query(query) = query.map_err(|_| ApiError::invalid("query"))?;
    let replica = state.replica.clone().ok_or(conflict("not_a_replica"))?;
    if query.wait == Some(true) {
        return Ok(Json(replica.pull(&state).await).into_response());
    }
    let mut status = replica.status();
    if !status.in_progress {
        let state = state.clone();
        tokio::spawn(async move { replica.pull(&state).await });
        status.in_progress = true;
    }
    Ok((StatusCode::ACCEPTED, Json(status)).into_response())
}
