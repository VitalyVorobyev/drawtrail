//! Helpers shared by the API tests: a library in a temporary directory and generated files.
//! Every image and recording is generated here; no real artwork is used.

#![allow(dead_code)]

use std::{
    io::Cursor,
    path::{Path, PathBuf},
};

use axum::{
    body::Body,
    http::{HeaderMap, Method, Request, StatusCode, header},
};
use drawtrail_server::{AppState, app};
use http_body_util::BodyExt;
use image::{ImageFormat, Rgb, RgbImage};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tempfile::TempDir;
use tower::ServiceExt;

pub const BOUNDARY: &str = "drawtrail-test-boundary";
pub const PROFILE_HEADER: &str = "x-drawtrail-profile";

pub struct Reply {
    pub status: StatusCode,
    pub headers: HeaderMap,
    pub body: Vec<u8>,
}

impl Reply {
    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.body).expect("JSON body")
    }

    pub fn header(&self, name: header::HeaderName) -> &str {
        self.headers
            .get(name)
            .map(|value| value.to_str().unwrap())
            .unwrap_or("")
    }

    /// Asserts the status and returns the JSON body.
    #[track_caller]
    pub fn expect(&self, status: StatusCode) -> Value {
        assert_eq!(
            self.status,
            status,
            "{}",
            String::from_utf8_lossy(&self.body)
        );
        // Null for an empty or binary body.
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }

    /// Asserts an error reply with this status and code.
    #[track_caller]
    pub fn expect_error(&self, status: StatusCode, code: &str) {
        assert_eq!(self.expect(status)["code"], code);
    }
}

/// The `Host` a client on the same machine sends, unless the test sets its own.
pub const TEST_HOST: &str = "127.0.0.1:4780";

pub async fn send(state: &AppState, mut request: Request<Body>) -> Reply {
    if !request.headers().contains_key(header::HOST) {
        request
            .headers_mut()
            .insert(header::HOST, header::HeaderValue::from_static(TEST_HOST));
    }
    let response = app(state.clone()).oneshot(request).await.unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let body = response.into_body().collect().await.unwrap().to_bytes();
    Reply {
        status,
        headers,
        body: body.to_vec(),
    }
}

pub async fn get(state: &AppState, uri: &str) -> Reply {
    send(state, Request::get(uri).body(Body::empty()).unwrap()).await
}

/// A request acting as `profile` (the default profile when `None`), with an optional JSON body.
pub async fn call(
    state: &AppState,
    method: Method,
    uri: &str,
    profile: Option<&str>,
    body: Option<Value>,
) -> Reply {
    let mut request = Request::builder().method(method).uri(uri);
    if let Some(profile) = profile {
        request = request.header(PROFILE_HEADER, profile);
    }
    let body = match body {
        Some(body) => {
            request = request.header(header::CONTENT_TYPE, "application/json");
            Body::from(body.to_string())
        }
        None => Body::empty(),
    };
    send(state, request.body(body).unwrap()).await
}

pub async fn open(dir: &TempDir) -> AppState {
    AppState::open(dir.path()).await.unwrap()
}

/// A synthetic picture: a colour gradient, so resizing and encoding have something to do.
pub fn picture(width: u32, height: u32) -> RgbImage {
    RgbImage::from_fn(width, height, |x, y| {
        Rgb([(x * 255 / width) as u8, (y * 255 / height) as u8, 120])
    })
}

pub fn encode(image: &RgbImage, format: ImageFormat) -> Vec<u8> {
    let mut bytes = Cursor::new(Vec::new());
    image.write_to(&mut bytes, format).unwrap();
    bytes.into_inner()
}

pub fn png(width: u32, height: u32) -> Vec<u8> {
    encode(&picture(width, height), ImageFormat::Png)
}

/// A JPEG whose EXIF block says "rotate 90 degrees clockwise to display" (orientation 6).
pub fn jpeg_rotated(width: u32, height: u32) -> Vec<u8> {
    let jpeg = encode(&picture(width, height), ImageFormat::Jpeg);
    let mut exif = b"Exif\0\0MM\0\x2a\0\0\0\x08".to_vec();
    exif.extend_from_slice(&[0, 1]); // one IFD entry
    exif.extend_from_slice(&[0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0]); // Orientation = 6
    exif.extend_from_slice(&[0, 0, 0, 0]); // no further IFD
    let mut out = jpeg[..2].to_vec(); // SOI
    out.extend_from_slice(&[0xff, 0xe1]);
    out.extend_from_slice(&u16::try_from(exif.len() + 2).unwrap().to_be_bytes());
    out.extend_from_slice(&exif);
    out.extend_from_slice(&jpeg[2..]);
    out
}

/// A short generated recording: a WAV file holding a sine tone. `seed` varies the bytes.
pub fn wav(seed: u8) -> Vec<u8> {
    let samples: Vec<u8> = (0..800u32)
        .map(|n| {
            let phase = f64::from(n) * (0.05 + f64::from(seed) * 0.01);
            (128.0 + 100.0 * phase.sin()) as u8
        })
        .collect();
    let mut out = b"RIFF".to_vec();
    out.extend_from_slice(&(36 + samples.len() as u32).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&8000u32.to_le_bytes()); // sample rate
    out.extend_from_slice(&8000u32.to_le_bytes()); // byte rate
    out.extend_from_slice(&1u16.to_le_bytes()); // block align
    out.extend_from_slice(&8u16.to_le_bytes()); // bits per sample
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(samples.len() as u32).to_le_bytes());
    out.extend_from_slice(&samples);
    out
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

pub fn multipart(fields: &[(&str, &str)], file: Option<(&str, &[u8])>) -> Vec<u8> {
    let mut body = Vec::new();
    for (name, value) in fields {
        body.extend_from_slice(
            format!(
                "--{BOUNDARY}\r\ncontent-disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n"
            )
            .as_bytes(),
        );
    }
    if let Some((filename, bytes)) = file {
        body.extend_from_slice(
            format!(
                "--{BOUNDARY}\r\ncontent-disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\n\
                 content-type: application/octet-stream\r\n\r\n"
            )
            .as_bytes(),
        );
        body.extend_from_slice(bytes);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{BOUNDARY}--\r\n").as_bytes());
    body
}

/// A multipart POST to any upload endpoint.
pub fn upload_to(uri: &str, body: Vec<u8>) -> Request<Body> {
    Request::post(uri)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={BOUNDARY}"),
        )
        .body(Body::from(body))
        .unwrap()
}

pub fn upload_request(body: Vec<u8>) -> Request<Body> {
    upload_to("/api/artworks", body)
}

/// Posts a file with text fields to an upload endpoint, as the default profile.
pub async fn post_file(
    state: &AppState,
    uri: &str,
    fields: &[(&str, &str)],
    filename: &str,
    bytes: &[u8],
) -> Reply {
    let body = multipart(fields, Some((filename, bytes)));
    send(state, upload_to(uri, body)).await
}

pub async fn default_profile(state: &AppState) -> String {
    let profiles = get(state, "/api/profiles").await.json();
    profiles[0]["id"].as_str().unwrap().to_owned()
}

/// Adds a profile and returns its ID.
pub async fn add_profile(state: &AppState, name: &str, kind: &str) -> String {
    let body = serde_json::json!({ "display_name": name, "kind": kind });
    let reply = call(state, Method::POST, "/api/profiles", None, Some(body)).await;
    reply.expect(StatusCode::CREATED)["id"]
        .as_str()
        .unwrap()
        .to_owned()
}

pub async fn upload_as(state: &AppState, artist: &str, filename: &str, bytes: &[u8]) -> Reply {
    let body = multipart(&[("artist_id", artist)], Some((filename, bytes)));
    send(state, upload_request(body)).await
}

/// Uploads as the default profile and returns the created artwork.
pub async fn upload(state: &AppState, bytes: &[u8]) -> Value {
    let artist = default_profile(state).await;
    let reply = upload_as(state, &artist, "drawing.png", bytes).await;
    assert_eq!(reply.status, StatusCode::CREATED, "{:?}", reply.json());
    reply.json()
}

/// The ID of a JSON object.
pub fn id(value: &Value) -> String {
    value["id"].as_str().expect("an id").to_owned()
}

pub fn files_under(dir: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let mut pending = vec![dir.to_path_buf()];
    while let Some(dir) = pending.pop() {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                pending.push(path);
            } else {
                files.push(path);
            }
        }
    }
    files
}

/// Where the store keeps the original with this hash.
pub fn original_path(dir: &TempDir, sha256: &str) -> PathBuf {
    dir.path()
        .join("originals")
        .join(&sha256[0..2])
        .join(&sha256[2..4])
        .join(sha256)
}

/// Fills a library with at least one row in every table: three profiles (one with a PIN),
/// a two-page work with a correction recipe, a project file, a time-lapse and a recording,
/// a story with an earlier version, a comment, favourites, tags, a work in the trash that
/// shares its file with another, and a work with an approximate date.
pub async fn populate(state: &AppState) {
    use serde_json::json;
    let ok = StatusCode::OK;
    let created = StatusCode::CREATED;
    let adult = default_profile(state).await;
    let child = add_profile(state, "Generated Artist", "child").await;
    let parent = add_profile(state, "Generated Parent", "adult").await;
    call(
        state,
        Method::PUT,
        &format!("/api/profiles/{adult}/pin"),
        None,
        Some(json!({ "pin": "2468" })),
    )
    .await
    .expect(ok);

    let first_bytes = png(200, 100);
    let first = upload_as(state, &child, "dragon.png", &first_bytes)
        .await
        .expect(created);
    let first_id = id(&first);
    let work = format!("/api/artworks/{first_id}");
    call(
        state,
        Method::PATCH,
        &work,
        Some(&child),
        Some(json!({
            "title": "Generated dragon",
            "medium": "pencil",
            "created_date": { "value": "2024-07", "precision": "month" },
            "physical_location": "blue folder",
        })),
    )
    .await
    .expect(ok);
    post_file(
        state,
        &format!("{work}/pages"),
        &[("label", "back")],
        "b.png",
        &png(90, 120),
    )
    .await
    .expect(created);
    let page = id(&first["pages"][0]);
    call(
        state,
        Method::PUT,
        &format!("/api/pages/{page}/correction"),
        Some(&parent),
        Some(json!({ "corners": [[50, 20], [150, 20], [150, 80], [50, 80]], "quarter_turns": 1 })),
    )
    .await
    .expect(ok);

    let assets = format!("{work}/assets");
    let mut project = b"generated project file ".to_vec();
    project.extend_from_slice(&[3; 5000]);
    post_file(
        state,
        &assets,
        &[("role", "native_source")],
        "p.bin",
        &project,
    )
    .await
    .expect(created);
    let mut video = b"\0\0\0\x18ftypisom\0\0\x02\0isomiso2".to_vec();
    video.extend_from_slice(&[7; 200]);
    post_file(state, &assets, &[("role", "timelapse")], "t.mp4", &video)
        .await
        .expect(created);
    let audio = post_file(state, &assets, &[("role", "audio")], "s.wav", &wav(1))
        .await
        .expect(created);

    let story = format!("{work}/story");
    for body in [
        json!({ "text": "A generated dragon guards a generated lighthouse." }),
        json!({ "text": "It guards the lighthouse at night.", "audio_asset_id": audio["id"] }),
    ] {
        call(state, Method::PUT, &story, Some(&child), Some(body))
            .await
            .expect(ok);
    }
    call(
        state,
        Method::POST,
        &format!("{work}/comments"),
        Some(&parent),
        Some(json!({ "text": "A generated remark." })),
    )
    .await
    .expect(created);
    for profile in [&child, &adult] {
        let reply = call(
            state,
            Method::PUT,
            &format!("{work}/favorite"),
            Some(profile),
            None,
        )
        .await;
        assert!(reply.status.is_success(), "{:?}", reply.status);
    }
    call(
        state,
        Method::PUT,
        &format!("{work}/tags"),
        Some(&child),
        Some(json!({ "labels": ["Dragons", "sea"] })),
    )
    .await
    .expect(ok);

    // The same bytes as the first work, in the trash.
    let twin = upload_as(state, &parent, "again.png", &first_bytes)
        .await
        .expect(created);
    call(
        state,
        Method::DELETE,
        &format!("/api/artworks/{}", id(&twin)),
        None,
        None,
    )
    .await
    .expect(ok);

    let third = upload_as(state, &child, "sketch.jpg", &jpeg_rotated(80, 60))
        .await
        .expect(created);
    call(
        state,
        Method::PATCH,
        &format!("/api/artworks/{}", id(&third)),
        Some(&child),
        Some(json!({ "created_date": { "value": "2023", "precision": "year" }, "state": "in_progress" })),
    )
    .await
    .expect(ok);

    // Tags as the family manages them: one put on two works at once, one with a colour and
    // a chosen cover, and one that nothing carries any more.
    call(
        state,
        Method::POST,
        "/api/tags/bulk",
        Some(&parent),
        Some(json!({ "artwork_ids": [first_id, id(&third)], "add": ["Paper", "leftover"] })),
    )
    .await
    .expect(ok);
    call(
        state,
        Method::POST,
        "/api/tags/bulk",
        Some(&parent),
        Some(json!({ "artwork_ids": [first_id, id(&third)], "remove": ["leftover"] })),
    )
    .await
    .expect(ok);
    let tags = get(state, "/api/tags").await.expect(ok);
    let paper = tags
        .as_array()
        .unwrap()
        .iter()
        .find(|tag| tag["label"] == "Paper")
        .map(id)
        .unwrap();
    call(
        state,
        Method::PATCH,
        &format!("/api/tags/{paper}"),
        Some(&child),
        Some(json!({ "color": "teal", "cover_artwork_id": first_id })),
    )
    .await
    .expect(ok);
    state.derivatives.idle().await;
}

/// Every row of every table of the library in `dir`, read straight from its database.
pub async fn table_rows(
    dir: &Path,
) -> std::collections::BTreeMap<String, Vec<drawtrail_server::dump::Row>> {
    let pool = drawtrail_server::db::open_read_only(&dir.join("drawtrail.sqlite"))
        .await
        .unwrap();
    let mut connection = pool.acquire().await.unwrap();
    let mut tables = drawtrail_server::dump::all_tables(&mut connection)
        .await
        .unwrap();
    tables.insert(
        "library".to_owned(),
        drawtrail_server::dump::rows(&mut connection, "library")
            .await
            .unwrap(),
    );
    drop(connection);
    pool.close().await;
    tables
}

/// Every original of the library in `dir`: hash (the file name) to bytes.
pub fn originals(dir: &Path) -> std::collections::BTreeMap<String, Vec<u8>> {
    let root = dir.join("originals");
    if !root.exists() {
        return std::collections::BTreeMap::new();
    }
    files_under(&root)
        .into_iter()
        .map(|path| {
            (
                path.file_name().unwrap().to_str().unwrap().to_owned(),
                std::fs::read(&path).unwrap(),
            )
        })
        .collect()
}

pub fn decoded_size(bytes: &[u8]) -> (u32, u32) {
    let image = image::load_from_memory(bytes).unwrap();
    (image.width(), image.height())
}
