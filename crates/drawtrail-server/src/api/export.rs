//! `GET /api/export`: the whole library as a ZIP download (ADR 0008), streamed as it is made.

use std::io::{self, Write};

use axum::{
    body::{Body, Bytes},
    extract::{Query, State, rejection::QueryRejection},
    http::{
        HeaderMap, HeaderValue,
        header::{CACHE_CONTROL, CONTENT_DISPOSITION, CONTENT_TYPE, X_CONTENT_TYPE_OPTIONS},
    },
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use tokio::sync::mpsc;
use utoipa::IntoParams;

use super::{ActingProfile, forbidden, media::FileBytes, parse_id, profiles};
use crate::{
    db,
    error::{ApiError, ErrorBody},
    export::Export,
    state::AppState,
};

/// Bytes gathered before a piece of the archive is handed to the connection.
const CHUNK: usize = 256 * 1024;

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct ExportQuery {
    /// Acting profile ID, for a plain download link, which cannot send the header.
    /// Takes precedence over `X-Drawtrail-Profile`.
    pub profile: Option<String>,
}

/// Hands what the ZIP writer produces to the response body, from a blocking thread.
struct ChannelWriter {
    sender: mpsc::Sender<io::Result<Bytes>>,
    buffer: Vec<u8>,
}

impl ChannelWriter {
    fn send(&mut self) -> io::Result<()> {
        if self.buffer.is_empty() {
            return Ok(());
        }
        let chunk = Bytes::from(std::mem::replace(
            &mut self.buffer,
            Vec::with_capacity(CHUNK),
        ));
        // Fails when the browser has gone away, which ends the export.
        self.sender
            .blocking_send(Ok(chunk))
            .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))
    }
}

impl Write for ChannelWriter {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.buffer.extend_from_slice(bytes);
        if self.buffer.len() >= CHUNK {
            self.send()?;
        }
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[utoipa::path(
    get,
    path = "/api/export",
    params(
        ExportQuery,
        ("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; must be an adult")
    ),
    responses(
        (status = 200, description = "A ZIP with `manifest.json` and `originals/<sha256>`: everything needed to restore the library. PIN hashes are not included. A download that breaks off is not a valid archive", content_type = "application/zip", body = FileBytes),
        (status = 400, body = ErrorBody),
        (status = 403, description = "`adult_required` or `read_only_access`", body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn export(
    State(state): State<AppState>,
    ActingProfile(header_profile): ActingProfile,
    query: Result<Query<ExportQuery>, QueryRejection>,
) -> Result<Response, ApiError> {
    let Query(query) = query.map_err(|_| ApiError::invalid("query"))?;
    let acting_profile = match query.profile {
        None => header_profile,
        Some(profile) => {
            let id = parse_id(&profile).ok_or(ApiError::unknown_profile("profile"))?;
            if !db::profile_exists(&state.db, &id).await? {
                return Err(ApiError::unknown_profile("profile"));
            }
            id
        }
    };
    if !profiles::is_adult(&state.db, &acting_profile).await? {
        return Err(forbidden("adult_required"));
    }

    // Held until the last byte is written: no file named in the manifest may be removed by
    // emptying the trash while the archive is being made.
    let keep_files = state.store_lock.clone().read_owned().await;
    let export = Export::prepare(&state.db)
        .await
        .map_err(|err| ApiError::internal("export", err))?;
    let date: String = export
        .manifest
        .exported_at
        .chars()
        .take(10)
        .filter(char::is_ascii_digit)
        .collect();

    let (sender, mut receiver) = mpsc::channel::<io::Result<Bytes>>(4);
    let media = state.media.clone();
    tokio::task::spawn_blocking(move || {
        let _keep_files = keep_files;
        let writer = ChannelWriter {
            sender: sender.clone(),
            buffer: Vec::with_capacity(CHUNK),
        };
        let finished = export
            .write_zip(&media, writer)
            .map_err(|err| {
                eprintln!("error: export: {}", err.code());
                io::Error::other(err.code())
            })
            .and_then(|mut writer| writer.send());
        if let Err(err) = finished {
            // Breaks the response off, so the browser reports a failed download instead of
            // keeping half an archive as if it were whole.
            let _ = sender.blocking_send(Err(err));
        }
    });

    let mut headers = HeaderMap::new();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/zip"));
    headers.insert(
        CONTENT_DISPOSITION,
        HeaderValue::from_str(&format!(
            "attachment; filename=\"drawtrail-export-{date}.zip\""
        ))
        .unwrap_or(HeaderValue::from_static("attachment")),
    );
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    let stream = futures_util::stream::poll_fn(move |context| receiver.poll_recv(context));
    Ok((headers, Body::from_stream(stream)).into_response())
}
