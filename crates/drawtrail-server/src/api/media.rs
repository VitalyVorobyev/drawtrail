//! Media files: originals with range support, derivatives from the cache.
//! URLs contain the content hash, so responses never change and are cached forever.

use std::io::SeekFrom;

use axum::{
    Extension,
    body::Body,
    extract::{Path, State},
    http::{
        HeaderMap, HeaderValue, StatusCode,
        header::{
            ACCEPT_RANGES, CACHE_CONTROL, CONTENT_DISPOSITION, CONTENT_LENGTH, CONTENT_RANGE,
            CONTENT_SECURITY_POLICY, CONTENT_TYPE, ETAG, IF_NONE_MATCH, RANGE,
            X_CONTENT_TYPE_OPTIONS,
        },
    },
    response::{IntoResponse, Response},
};
use tokio::{
    fs::File,
    io::{AsyncReadExt, AsyncSeekExt},
};
use tokio_util::io::ReaderStream;

use super::forbidden;
use crate::{
    access::CallerKind,
    derivatives::{DERIVATIVE_MIME, DerivativeError, Variant},
    error::{ApiError, ErrorBody},
    media::{MIME_OCTET_STREAM, is_safe_inline_mime, is_sha256},
    state::AppState,
};

/// Raw file content, as it appears in the OpenAPI document.
#[derive(utoipa::ToSchema)]
#[schema(value_type = String, format = Binary)]
#[allow(dead_code)]
pub struct FileBytes(Vec<u8>);

const IMMUTABLE: HeaderValue = HeaderValue::from_static("private, max-age=31536000, immutable");
const REVALIDATE: HeaderValue = HeaderValue::from_static("private, no-cache");
const MEDIA_CSP: HeaderValue =
    HeaderValue::from_static("default-src 'none'; sandbox; frame-ancestors 'none'");

/// MIME type of the asset with this hash, or `not_found`. Only files with an asset row are served;
/// when `include_trashed` is false, hashes belonging solely to trashed artworks return `not_found`.
async fn asset_mime(
    state: &AppState,
    sha256: &str,
    include_trashed: bool,
) -> Result<String, ApiError> {
    if !is_sha256(sha256) {
        return Err(ApiError::not_found());
    }
    let query = if include_trashed {
        // The same bytes may also be attached somewhere as an opaque file; prefer a recognised type.
        sqlx::query_scalar(
            "SELECT mime_type FROM media_asset WHERE sha256 = ?1 ORDER BY mime_type = ?2, id LIMIT 1",
        )
    } else {
        sqlx::query_scalar(
            "SELECT m.mime_type FROM media_asset m \
             LEFT JOIN page p ON p.id = m.page_id \
             JOIN artwork a ON a.id = COALESCE(m.artwork_id, p.artwork_id) \
             WHERE m.sha256 = ?1 AND a.trashed_at IS NULL \
             ORDER BY m.mime_type = ?2, m.id LIMIT 1",
        )
    };
    query
        .bind(sha256)
        .bind(MIME_OCTET_STREAM)
        .fetch_optional(&state.db)
        .await?
        .ok_or(ApiError::not_found())
}

/// Whether a read-only visitor may stream the raw bytes of `sha256` (audio stories and
/// timelapse videos on live works; never raw GPS-bearing image originals or `native_source` files).
async fn readable_as_raw_by_guest(state: &AppState, sha256: &str) -> Result<bool, ApiError> {
    let allowed: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM media_asset m \
         LEFT JOIN page p ON p.id = m.page_id \
         JOIN artwork a ON a.id = COALESCE(m.artwork_id, p.artwork_id) \
         WHERE m.sha256 = ?1 AND a.trashed_at IS NULL AND m.role IN ('audio', 'timelapse') \
         LIMIT 1",
    )
    .bind(sha256)
    .fetch_optional(&state.db)
    .await?;
    Ok(allowed.is_some())
}

fn header(value: &str) -> HeaderValue {
    HeaderValue::from_str(value).unwrap_or(HeaderValue::from_static("application/octet-stream"))
}

/// A requested byte range, resolved against the file length.
#[derive(Debug, PartialEq, Eq)]
enum Range {
    /// No usable `Range` header: send everything.
    Full,
    /// Inclusive start and end.
    Partial(u64, u64),
    Unsatisfiable,
}

/// Supports a single `bytes` range. Anything else is ignored, which HTTP permits.
fn parse_range(header: Option<&HeaderValue>, len: u64) -> Range {
    let Some(spec) = header
        .and_then(|value| value.to_str().ok())
        .and_then(|text| text.trim().strip_prefix("bytes="))
    else {
        return Range::Full;
    };
    let Some((start, end)) = spec.split_once('-') else {
        return Range::Full;
    };
    let (start, end) = (start.trim(), end.trim());
    let number = |text: &str| text.parse::<u64>().ok();
    match (start.is_empty(), end.is_empty()) {
        // `-N`: the last N bytes.
        (true, false) => match number(end) {
            Some(0) => Range::Unsatisfiable,
            Some(_) if len == 0 => Range::Unsatisfiable,
            Some(suffix) => Range::Partial(len.saturating_sub(suffix), len - 1),
            None => Range::Full,
        },
        (false, _) => {
            let Some(start) = number(start) else {
                return Range::Full;
            };
            let end = if end.is_empty() {
                Some(u64::MAX)
            } else {
                number(end)
            };
            match end {
                None => Range::Full,
                Some(end) if end < start => Range::Full,
                Some(_) if start >= len => Range::Unsatisfiable,
                Some(end) => Range::Partial(start, end.min(len - 1)),
            }
        }
        (true, true) => Range::Full,
    }
}

#[utoipa::path(
    get,
    path = "/api/media/{sha256}/original",
    params(
        ("sha256" = String, Path, description = "SHA-256 of the file, lowercase hex"),
        ("Range" = Option<String>, Header, description = "Single byte range")
    ),
    responses(
        (status = 200, description = "The imported bytes, unmodified", content_type = "application/octet-stream", body = FileBytes),
        (status = 206, description = "The requested byte range", content_type = "application/octet-stream", body = FileBytes),
        (status = 304, description = "Not modified"),
        (status = 404, body = ErrorBody),
        (status = 416, body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn get_original(
    State(state): State<AppState>,
    caller: Option<Extension<CallerKind>>,
    Path(sha256): Path<String>,
    request_headers: HeaderMap,
) -> Result<Response, ApiError> {
    let caller = caller.map_or(CallerKind::Writer, |Extension(kind)| kind);
    let mime = asset_mime(&state, &sha256, caller.can_see_trashed()).await?;
    if !caller.can_read_raw_originals() && !readable_as_raw_by_guest(&state, &sha256).await? {
        return Err(forbidden("read_only_access"));
    }
    let etag = header(&format!("\"{sha256}\""));
    let mut headers = HeaderMap::new();
    headers.insert(CACHE_CONTROL, IMMUTABLE);
    headers.insert(ETAG, etag.clone());
    headers.insert(CONTENT_SECURITY_POLICY, MEDIA_CSP);
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    if request_headers.get(IF_NONE_MATCH) == Some(&etag) {
        return Ok((StatusCode::NOT_MODIFIED, headers).into_response());
    }

    let mut file = match File::open(state.media.original_path(&sha256)).await {
        Ok(file) => file,
        // A row without bytes cannot be created by this server; report it rather than hide it.
        Err(err) => return Err(ApiError::internal("original missing", err)),
    };
    let len = file.metadata().await?.len();
    if is_safe_inline_mime(&mime) {
        headers.insert(CONTENT_TYPE, header(&mime));
    } else {
        headers.insert(CONTENT_TYPE, HeaderValue::from_static(MIME_OCTET_STREAM));
        headers.insert(CONTENT_DISPOSITION, HeaderValue::from_static("attachment"));
    }
    headers.insert(ACCEPT_RANGES, HeaderValue::from_static("bytes"));

    let (status, start, count) = match parse_range(request_headers.get(RANGE), len) {
        Range::Full => (StatusCode::OK, 0, len),
        Range::Partial(start, end) => {
            headers.insert(CONTENT_RANGE, header(&format!("bytes {start}-{end}/{len}")));
            (StatusCode::PARTIAL_CONTENT, start, end - start + 1)
        }
        Range::Unsatisfiable => {
            let mut response =
                ApiError::new(StatusCode::RANGE_NOT_SATISFIABLE, "range_not_satisfiable")
                    .into_response();
            response
                .headers_mut()
                .insert(CONTENT_RANGE, header(&format!("bytes */{len}")));
            return Ok(response);
        }
    };
    if start > 0 {
        file.seek(SeekFrom::Start(start)).await?;
    }
    headers.insert(CONTENT_LENGTH, HeaderValue::from(count));
    let body = Body::from_stream(ReaderStream::new(file.take(count)));
    Ok((status, headers, body).into_response())
}

async fn derivative(
    state: &AppState,
    sha256: &str,
    variant: Variant,
    caller: CallerKind,
) -> Result<Response, ApiError> {
    let mime = asset_mime(state, sha256, caller.can_see_trashed()).await?;
    let path = state
        .derivatives
        .ensure(sha256, &mime, variant)
        .await
        .map_err(derivative_error)?;
    // The URL names the content hash, so the response never changes.
    serve_derivative(&path, true).await
}

pub(super) fn derivative_error(err: DerivativeError) -> ApiError {
    match err {
        DerivativeError::HeicUnsupported => {
            ApiError::new(StatusCode::NOT_IMPLEMENTED, "heic_decoder_unavailable")
        }
        DerivativeError::Undecodable => {
            ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "undecodable_image")
        }
        DerivativeError::Io(err) => ApiError::internal("derivative", err),
    }
}

/// Sends a cached derivative. `immutable` says whether the URL it was asked by can ever show
/// anything else; if it can, the browser must ask again each time.
pub(super) async fn serve_derivative(
    path: &std::path::Path,
    immutable: bool,
) -> Result<Response, ApiError> {
    let file = File::open(path).await?;
    let len = file.metadata().await?.len();
    let mut headers = HeaderMap::new();
    headers.insert(
        CACHE_CONTROL,
        if immutable { IMMUTABLE } else { REVALIDATE },
    );
    headers.insert(CONTENT_TYPE, HeaderValue::from_static(DERIVATIVE_MIME));
    headers.insert(CONTENT_LENGTH, HeaderValue::from(len));
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(CONTENT_SECURITY_POLICY, MEDIA_CSP);
    Ok((headers, Body::from_stream(ReaderStream::new(file))).into_response())
}

#[utoipa::path(
    get,
    path = "/api/media/{sha256}/thumb",
    params(("sha256" = String, Path, description = "SHA-256 of the original, lowercase hex")),
    responses(
        (status = 200, description = "Thumbnail, about 400 px on the long edge", content_type = "image/jpeg", body = FileBytes),
        (status = 404, body = ErrorBody),
        (status = 422, body = ErrorBody),
        (status = 500, body = ErrorBody),
        (status = 501, body = ErrorBody)
    )
)]
pub async fn get_thumb(
    State(state): State<AppState>,
    caller: Option<Extension<CallerKind>>,
    Path(sha256): Path<String>,
) -> Result<Response, ApiError> {
    let caller = caller.map_or(CallerKind::Writer, |Extension(kind)| kind);
    derivative(&state, &sha256, Variant::Thumb, caller).await
}

#[utoipa::path(
    get,
    path = "/api/media/{sha256}/preview",
    params(("sha256" = String, Path, description = "SHA-256 of the original, lowercase hex")),
    responses(
        (status = 200, description = "Preview, about 2000 px on the long edge", content_type = "image/jpeg", body = FileBytes),
        (status = 404, body = ErrorBody),
        (status = 422, body = ErrorBody),
        (status = 500, body = ErrorBody),
        (status = 501, body = ErrorBody)
    )
)]
pub async fn get_preview(
    State(state): State<AppState>,
    caller: Option<Extension<CallerKind>>,
    Path(sha256): Path<String>,
) -> Result<Response, ApiError> {
    let caller = caller.map_or(CallerKind::Writer, |Extension(kind)| kind);
    derivative(&state, &sha256, Variant::Preview, caller).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn range(text: &str, len: u64) -> Range {
        parse_range(Some(&HeaderValue::from_str(text).unwrap()), len)
    }

    #[test]
    fn resolves_single_byte_ranges() {
        assert_eq!(parse_range(None, 10), Range::Full);
        assert_eq!(range("bytes=0-3", 10), Range::Partial(0, 3));
        assert_eq!(range("bytes=4-", 10), Range::Partial(4, 9));
        assert_eq!(range("bytes=-3", 10), Range::Partial(7, 9));
        assert_eq!(range("bytes=-30", 10), Range::Partial(0, 9));
        assert_eq!(range("bytes=5-500", 10), Range::Partial(5, 9));
        assert_eq!(range("bytes=9-9", 10), Range::Partial(9, 9));
    }

    #[test]
    fn rejects_ranges_outside_the_file() {
        assert_eq!(range("bytes=10-", 10), Range::Unsatisfiable);
        assert_eq!(range("bytes=-0", 10), Range::Unsatisfiable);
        assert_eq!(range("bytes=0-", 0), Range::Unsatisfiable);
    }

    #[test]
    fn ignores_what_it_does_not_understand() {
        assert_eq!(range("bytes=0-1,4-5", 10), Range::Full);
        assert_eq!(range("items=0-1", 10), Range::Full);
        assert_eq!(range("bytes=5-2", 10), Range::Full);
        assert_eq!(range("bytes=a-b", 10), Range::Full);
        assert_eq!(range("bytes=-", 10), Range::Full);
    }
}
