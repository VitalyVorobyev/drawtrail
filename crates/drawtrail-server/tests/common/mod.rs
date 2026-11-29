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

pub async fn send(state: &AppState, request: Request<Body>) -> Reply {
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

pub fn decoded_size(bytes: &[u8]) -> (u32, u32) {
    let image = image::load_from_memory(bytes).unwrap();
    (image.width(), image.height())
}
