//! End-to-end tests of the API against a library in a temporary directory.
//! Every image is generated here; no real artwork is used.

use std::{
    io::Cursor,
    path::{Path, PathBuf},
};

use axum::{
    body::Body,
    http::{HeaderMap, Request, StatusCode, header},
};
use drawtrail_server::{AppState, app};
use http_body_util::BodyExt;
use image::{ImageFormat, Rgb, RgbImage};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tempfile::TempDir;
use tower::ServiceExt;

const BOUNDARY: &str = "drawtrail-test-boundary";

struct Reply {
    status: StatusCode,
    headers: HeaderMap,
    body: Vec<u8>,
}

impl Reply {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).expect("JSON body")
    }

    fn header(&self, name: header::HeaderName) -> &str {
        self.headers
            .get(name)
            .map(|value| value.to_str().unwrap())
            .unwrap_or("")
    }
}

async fn send(state: &AppState, request: Request<Body>) -> Reply {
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

async fn get(state: &AppState, uri: &str) -> Reply {
    send(state, Request::get(uri).body(Body::empty()).unwrap()).await
}

async fn open(dir: &TempDir) -> AppState {
    AppState::open(dir.path()).await.unwrap()
}

/// A synthetic picture: a colour gradient, so resizing and encoding have something to do.
fn picture(width: u32, height: u32) -> RgbImage {
    RgbImage::from_fn(width, height, |x, y| {
        Rgb([(x * 255 / width) as u8, (y * 255 / height) as u8, 120])
    })
}

fn encode(image: &RgbImage, format: ImageFormat) -> Vec<u8> {
    let mut bytes = Cursor::new(Vec::new());
    image.write_to(&mut bytes, format).unwrap();
    bytes.into_inner()
}

fn png(width: u32, height: u32) -> Vec<u8> {
    encode(&picture(width, height), ImageFormat::Png)
}

/// A JPEG whose EXIF block says "rotate 90 degrees clockwise to display" (orientation 6).
fn jpeg_rotated(width: u32, height: u32) -> Vec<u8> {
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

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn multipart(fields: &[(&str, &str)], file: Option<(&str, &[u8])>) -> Vec<u8> {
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

fn upload_request(body: Vec<u8>) -> Request<Body> {
    Request::post("/api/artworks")
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={BOUNDARY}"),
        )
        .body(Body::from(body))
        .unwrap()
}

async fn default_profile(state: &AppState) -> String {
    let profiles = get(state, "/api/profiles").await.json();
    profiles[0]["id"].as_str().unwrap().to_owned()
}

async fn upload_as(state: &AppState, artist: &str, filename: &str, bytes: &[u8]) -> Reply {
    let body = multipart(&[("artist_id", artist)], Some((filename, bytes)));
    send(state, upload_request(body)).await
}

/// Uploads as the default profile and returns the created artwork.
async fn upload(state: &AppState, bytes: &[u8]) -> Value {
    let artist = default_profile(state).await;
    let reply = upload_as(state, &artist, "drawing.png", bytes).await;
    assert_eq!(reply.status, StatusCode::CREATED, "{:?}", reply.json());
    reply.json()
}

fn files_under(dir: &Path) -> Vec<PathBuf> {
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

fn decoded_size(bytes: &[u8]) -> (u32, u32) {
    let image = image::load_from_memory(bytes).unwrap();
    (image.width(), image.height())
}

#[tokio::test]
async fn first_start_creates_the_library_and_a_restart_leaves_it_unchanged() {
    let dir = TempDir::new().unwrap();
    let library_dir = dir.path().join("nested").join("library");

    let state = AppState::open(&library_dir).await.unwrap();
    for name in ["originals", "derived", "staging"] {
        assert!(library_dir.join(name).is_dir(), "{name}");
    }
    assert!(library_dir.join("drawtrail.sqlite").is_file());

    let health = get(&state, "/api/health").await;
    assert_eq!(health.status, StatusCode::OK);
    assert_eq!(health.json()["status"], "ok");

    let library = get(&state, "/api/library").await.json();
    assert_eq!(library["role"], "primary");
    assert_eq!(library["id"].as_str().unwrap().len(), 36);
    let profiles = get(&state, "/api/profiles").await.json();
    assert_eq!(profiles.as_array().unwrap().len(), 1);
    state.close().await;

    let state = AppState::open(&library_dir).await.unwrap();
    assert_eq!(get(&state, "/api/library").await.json(), library);
    assert_eq!(get(&state, "/api/profiles").await.json(), profiles);
}

#[tokio::test]
async fn upload_creates_a_one_page_artwork_that_survives_a_restart() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let source = png(64, 48);
    let hash = sha256_hex(&source);
    let artist = default_profile(&state).await;

    let created = upload(&state, &source).await;
    assert_eq!(created["artist_id"], artist.as_str());
    assert_eq!(created["created_by"], artist.as_str());
    assert_eq!(created["origin"], "paper");
    assert_eq!(created["state"], "finished");
    assert_eq!(created["title"], Value::Null);
    // Import time is never a creation date.
    assert_eq!(
        created["created_date"],
        json!({ "value": null, "precision": "unknown" })
    );
    let pages = created["pages"].as_array().unwrap();
    assert_eq!(pages.len(), 1);
    assert_eq!(pages[0]["position"], 0);
    assert_eq!(created["cover_page_id"], pages[0]["id"]);
    let asset = &pages[0]["assets"][0];
    assert_eq!(asset["sha256"], hash.as_str());
    assert_eq!(asset["role"], "original");
    assert_eq!(asset["mime_type"], "image/png");
    assert_eq!(asset["size_bytes"], source.len());
    assert_eq!(asset["original_filename"], "drawing.png");
    assert_eq!(
        (asset["width"].as_u64(), asset["height"].as_u64()),
        (Some(64), Some(48))
    );
    assert_eq!(asset["imported_by"], artist.as_str());

    let id = created["id"].as_str().unwrap();
    let expected_summary = json!({
        "id": id,
        "title": null,
        "artist_id": artist,
        "origin": "paper",
        "state": "finished",
        "created_date": { "value": null, "precision": "unknown" },
        "page_count": 1,
        "cover": {
            "sha256": hash,
            "width": 64,
            "height": 48,
            "thumbnail_url": format!("/api/media/{hash}/thumb?v=1"),
            "preview_url": format!("/api/media/{hash}/preview?v=1"),
        },
        "created_at": created["created_at"],
    });
    let list = get(&state, "/api/artworks").await.json();
    assert_eq!(
        list,
        json!({ "items": [expected_summary], "next_cursor": null })
    );
    assert_eq!(
        get(&state, &format!("/api/artworks/{id}")).await.json(),
        created
    );

    state.close().await;
    let state = open(&dir).await;
    assert_eq!(get(&state, "/api/artworks").await.json(), list);
    assert_eq!(
        get(&state, &format!("/api/artworks/{id}")).await.json(),
        created
    );
    let original = get(&state, &format!("/api/media/{hash}/original")).await;
    assert_eq!(original.body, source);
}

#[tokio::test]
async fn original_is_served_byte_for_byte_with_ranges_and_immutable_caching() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let source = png(40, 30);
    let hash = sha256_hex(&source);
    upload(&state, &source).await;
    let uri = format!("/api/media/{hash}/original");

    let full = get(&state, &uri).await;
    assert_eq!(full.status, StatusCode::OK);
    assert_eq!(full.body, source);
    assert_eq!(full.header(header::CONTENT_TYPE), "image/png");
    assert_eq!(
        full.header(header::CONTENT_LENGTH),
        source.len().to_string()
    );
    assert_eq!(full.header(header::ACCEPT_RANGES), "bytes");
    assert!(full.header(header::CACHE_CONTROL).contains("immutable"));

    let stored = dir
        .path()
        .join("originals")
        .join(&hash[0..2])
        .join(&hash[2..4])
        .join(&hash);
    assert_eq!(std::fs::read(&stored).unwrap(), source);
    assert!(std::fs::metadata(&stored).unwrap().permissions().readonly());

    let ranged = |range: &'static str| {
        let request = Request::get(&uri)
            .header(header::RANGE, range)
            .body(Body::empty())
            .unwrap();
        send(&state, request)
    };
    let part = ranged("bytes=5-14").await;
    assert_eq!(part.status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(part.body, &source[5..15]);
    assert_eq!(
        part.header(header::CONTENT_RANGE),
        format!("bytes 5-14/{}", source.len())
    );
    let tail = ranged("bytes=-7").await;
    assert_eq!(tail.status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(tail.body, &source[source.len() - 7..]);
    let beyond = ranged("bytes=999999-").await;
    assert_eq!(beyond.status, StatusCode::RANGE_NOT_SATISFIABLE);
    assert_eq!(beyond.json()["code"], "range_not_satisfiable");

    let revalidate = Request::get(&uri)
        .header(header::IF_NONE_MATCH, full.header(header::ETAG))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        send(&state, revalidate).await.status,
        StatusCode::NOT_MODIFIED
    );
}

#[tokio::test]
async fn derivatives_are_scaled_cached_and_rebuilt_after_the_cache_is_deleted() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let source = png(2400, 1200);
    let hash = sha256_hex(&source);
    upload(&state, &source).await;

    let thumb = get(&state, &format!("/api/media/{hash}/thumb")).await;
    assert_eq!(thumb.status, StatusCode::OK);
    assert_eq!(thumb.header(header::CONTENT_TYPE), "image/jpeg");
    assert!(thumb.header(header::CACHE_CONTROL).contains("immutable"));
    assert_eq!(decoded_size(&thumb.body), (400, 200));
    let preview = get(&state, &format!("/api/media/{hash}/preview")).await;
    assert_eq!(decoded_size(&preview.body), (2000, 1000));

    let derived = dir.path().join("derived");
    assert_eq!(files_under(&derived).len(), 2);

    state.derivatives.idle().await;
    std::fs::remove_dir_all(&derived).unwrap();
    let again = get(&state, &format!("/api/media/{hash}/thumb")).await;
    assert_eq!(again.status, StatusCode::OK);
    assert_eq!(again.body, thumb.body);
    assert_eq!(files_under(&derived).len(), 2);

    // The original is untouched by any of this.
    assert_eq!(
        get(&state, &format!("/api/media/{hash}/original"))
            .await
            .body,
        source
    );
    assert_eq!(files_under(&dir.path().join("staging")).len(), 0);
}

#[tokio::test]
async fn small_images_are_not_enlarged() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let source = png(30, 20);
    upload(&state, &source).await;
    let thumb = get(&state, &format!("/api/media/{}/thumb", sha256_hex(&source))).await;
    assert_eq!(decoded_size(&thumb.body), (30, 20));
}

#[tokio::test]
async fn exif_orientation_is_applied_to_dimensions_and_derivatives() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let source = jpeg_rotated(80, 40);
    let hash = sha256_hex(&source);

    let created = upload(&state, &source).await;
    let asset = &created["pages"][0]["assets"][0];
    assert_eq!(asset["mime_type"], "image/jpeg");
    assert_eq!(
        (asset["width"].as_u64(), asset["height"].as_u64()),
        (Some(40), Some(80))
    );

    let thumb = get(&state, &format!("/api/media/{hash}/thumb")).await;
    assert_eq!(decoded_size(&thumb.body), (40, 80));
    // The stored file still has its own orientation and bytes.
    assert_eq!(
        get(&state, &format!("/api/media/{hash}/original"))
            .await
            .body,
        source
    );
}

#[tokio::test]
async fn importing_the_same_bytes_again_stores_them_once() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let source = png(32, 32);

    let first = upload(&state, &source).await;
    let second = upload(&state, &source).await;

    // Equal bytes do not mean the same work: two artworks, one file.
    assert_ne!(first["id"], second["id"]);
    assert_eq!(
        first["pages"][0]["assets"][0]["sha256"],
        second["pages"][0]["assets"][0]["sha256"]
    );
    let stored = files_under(&dir.path().join("originals"));
    assert_eq!(stored.len(), 1);
    assert_eq!(std::fs::read(&stored[0]).unwrap(), source);
    assert_eq!(files_under(&dir.path().join("staging")).len(), 0);
    let list = get(&state, "/api/artworks").await.json();
    assert_eq!(list["items"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn a_crash_between_file_commit_and_database_insert_leaves_a_usable_library() {
    let dir = TempDir::new().unwrap();
    let source = png(48, 48);
    let hash = sha256_hex(&source);

    // The import path up to and including the file commit, then the process dies:
    // no transaction, no clean shutdown.
    {
        let state = open(&dir).await;
        let mut writer = state.media.begin().await.unwrap();
        writer.write(&source).await.unwrap();
        let staged = writer.finish().await.unwrap();
        state.media.commit(staged).await.unwrap();
        // A second upload was still in flight.
        let mut in_flight = state.media.begin().await.unwrap();
        in_flight.write(b"half an upl").await.unwrap();
        std::mem::forget(in_flight);
    }
    assert_eq!(files_under(&dir.path().join("staging")).len(), 1);

    let state = open(&dir).await;
    // Reopens cleanly: the stale upload is gone, the orphan is harmless and invisible.
    assert_eq!(files_under(&dir.path().join("staging")).len(), 0);
    let orphans = files_under(&dir.path().join("originals"));
    assert_eq!(orphans.len(), 1);
    assert_eq!(std::fs::read(&orphans[0]).unwrap(), source);
    assert_eq!(
        get(&state, "/api/artworks").await.json()["items"],
        json!([])
    );
    assert_eq!(
        get(&state, &format!("/api/media/{hash}/original"))
            .await
            .status,
        StatusCode::NOT_FOUND
    );

    // Retrying the import adopts the orphan instead of failing or duplicating it.
    let created = upload(&state, &source).await;
    assert_eq!(created["pages"][0]["assets"][0]["sha256"], hash.as_str());
    assert_eq!(files_under(&dir.path().join("originals")).len(), 1);
    assert_eq!(
        get(&state, &format!("/api/media/{hash}/original"))
            .await
            .body,
        source
    );
}

#[tokio::test]
async fn rejected_uploads_leave_no_files_and_no_rows() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let artist = default_profile(&state).await;
    let image = png(16, 16);
    let unknown = "0190a000-0000-7000-8000-000000000000";

    let not_an_image = upload_as(&state, &artist, "notes.txt", b"just some text").await;
    assert_eq!(not_an_image.status, StatusCode::UNSUPPORTED_MEDIA_TYPE);
    assert_eq!(
        not_an_image.json(),
        json!({ "code": "unsupported_media_type", "field": "file" })
    );

    let empty = upload_as(&state, &artist, "empty.png", b"").await;
    assert_eq!(empty.status, StatusCode::BAD_REQUEST);
    assert_eq!(
        empty.json(),
        json!({ "code": "invalid_request", "field": "file" })
    );

    let no_file = send(
        &state,
        upload_request(multipart(&[("artist_id", &artist)], None)),
    )
    .await;
    assert_eq!(
        no_file.json(),
        json!({ "code": "invalid_request", "field": "file" })
    );

    let no_artist = send(
        &state,
        upload_request(multipart(&[], Some(("a.png", &image)))),
    )
    .await;
    assert_eq!(no_artist.status, StatusCode::BAD_REQUEST);
    assert_eq!(
        no_artist.json(),
        json!({ "code": "invalid_request", "field": "artist_id" })
    );

    let unknown_artist = upload_as(&state, unknown, "a.png", &image).await;
    assert_eq!(unknown_artist.status, StatusCode::BAD_REQUEST);
    assert_eq!(
        unknown_artist.json(),
        json!({ "code": "unknown_profile", "field": "artist_id" })
    );

    let bad_origin = multipart(
        &[("artist_id", &artist), ("origin", "clay")],
        Some(("a.png", &image)),
    );
    let bad_origin = send(&state, upload_request(bad_origin)).await;
    assert_eq!(
        bad_origin.json(),
        json!({ "code": "invalid_request", "field": "origin" })
    );

    let mut as_stranger = upload_request(multipart(
        &[("artist_id", &artist)],
        Some(("a.png", &image)),
    ));
    as_stranger
        .headers_mut()
        .insert("x-drawtrail-profile", unknown.parse().unwrap());
    let as_stranger = send(&state, as_stranger).await;
    assert_eq!(as_stranger.status, StatusCode::BAD_REQUEST);
    assert_eq!(as_stranger.json()["code"], "unknown_profile");

    let not_multipart = Request::post("/api/artworks")
        .body(Body::from("{}"))
        .unwrap();
    assert_eq!(
        send(&state, not_multipart).await.status,
        StatusCode::BAD_REQUEST
    );

    assert_eq!(files_under(&dir.path().join("staging")).len(), 0);
    assert_eq!(files_under(&dir.path().join("originals")).len(), 0);
    assert_eq!(
        get(&state, "/api/artworks").await.json()["items"],
        json!([])
    );
}

#[tokio::test]
async fn uploaded_file_names_are_metadata_and_never_paths() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let artist = default_profile(&state).await;
    let source = png(16, 16);

    let reply = upload_as(&state, &artist, "../../../escape/evil.png", &source).await;
    assert_eq!(reply.status, StatusCode::CREATED);
    let asset = &reply.json()["pages"][0]["assets"][0];
    assert_eq!(asset["original_filename"], "../../../escape/evil.png");

    state.derivatives.idle().await;
    let hash = sha256_hex(&source);
    for file in files_under(dir.path()) {
        let relative = file
            .strip_prefix(dir.path())
            .unwrap()
            .to_str()
            .unwrap()
            .to_owned();
        assert!(
            relative.starts_with("drawtrail.sqlite")
                || relative.starts_with(&format!(
                    "originals/{}/{}/{hash}",
                    &hash[0..2],
                    &hash[2..4]
                ))
                || relative.starts_with(&format!("derived/{hash}/")),
            "unexpected file {relative}"
        );
    }
}

#[tokio::test]
async fn an_image_that_cannot_be_decoded_is_kept_but_has_no_derivatives() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let mut source = png(16, 16);
    source.truncate(20);
    let hash = sha256_hex(&source);

    let created = upload(&state, &source).await;
    let asset = &created["pages"][0]["assets"][0];
    assert_eq!(asset["width"], Value::Null);
    assert_eq!(
        get(&state, &format!("/api/media/{hash}/original"))
            .await
            .body,
        source
    );
    let thumb = get(&state, &format!("/api/media/{hash}/thumb")).await;
    assert_eq!(thumb.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(thumb.json(), json!({ "code": "undecodable_image" }));
}

/// HEIC is decoded through the system `sips` tool on macOS (ADR 0003).
#[cfg(target_os = "macos")]
#[tokio::test]
async fn heic_is_converted_for_derivatives_and_kept_as_uploaded() {
    let dir = TempDir::new().unwrap();
    let png_path = dir.path().join("fixture.png");
    let heic_path = dir.path().join("fixture.heic");
    std::fs::write(&png_path, png(128, 64)).unwrap();
    let converted = std::process::Command::new("/usr/bin/sips")
        .args(["-s", "format", "heic"])
        .arg(&png_path)
        .arg("--out")
        .arg(&heic_path)
        .output()
        .unwrap();
    assert!(converted.status.success());
    let source = std::fs::read(&heic_path).unwrap();
    let hash = sha256_hex(&source);

    let library = TempDir::new().unwrap();
    let state = open(&library).await;
    let created = upload(&state, &source).await;
    let asset = &created["pages"][0]["assets"][0];
    assert_eq!(asset["mime_type"], "image/heic");
    assert_eq!(
        (asset["width"].as_u64(), asset["height"].as_u64()),
        (Some(128), Some(64))
    );

    let thumb = get(&state, &format!("/api/media/{hash}/thumb")).await;
    assert_eq!(thumb.status, StatusCode::OK);
    assert_eq!(decoded_size(&thumb.body), (128, 64));
    let original = get(&state, &format!("/api/media/{hash}/original")).await;
    assert_eq!(original.header(header::CONTENT_TYPE), "image/heic");
    assert_eq!(original.body, source);
    state.derivatives.idle().await;
    assert_eq!(files_under(&library.path().join("staging")).len(), 0);
}

/// Elsewhere there is no HEIC decoder: the file is kept and derivatives report a clear code.
#[cfg(not(target_os = "macos"))]
#[tokio::test]
async fn heic_is_kept_and_derivatives_report_the_missing_decoder() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    // Only the container header matters here; nothing can decode it anyway.
    let source = b"\0\0\0\x18ftypheic\0\0\0\0mif1heic synthetic".to_vec();
    let hash = sha256_hex(&source);

    let created = upload(&state, &source).await;
    let asset = &created["pages"][0]["assets"][0];
    assert_eq!(asset["mime_type"], "image/heic");
    assert_eq!(asset["width"], Value::Null);
    assert_eq!(
        get(&state, &format!("/api/media/{hash}/original"))
            .await
            .body,
        source
    );
    let thumb = get(&state, &format!("/api/media/{hash}/thumb")).await;
    assert_eq!(thumb.status, StatusCode::NOT_IMPLEMENTED);
    assert_eq!(thumb.json(), json!({ "code": "heic_decoder_unavailable" }));
}

#[tokio::test]
async fn profiles_can_be_added_and_act_through_the_header() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let default = default_profile(&state).await;

    let post = |body: Value| {
        let request = Request::post("/api/profiles")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        send(&state, request)
    };
    let created = post(
        json!({ "display_name": " Test Artist ", "kind": "child", "birth_date": "2016-02-29" }),
    )
    .await;
    assert_eq!(created.status, StatusCode::CREATED);
    let child = created.json();
    assert_eq!(child["display_name"], "Test Artist");
    assert_eq!(child["kind"], "child");
    assert_eq!(child["birth_date"], "2016-02-29");
    let child_id = child["id"].as_str().unwrap();

    let profiles = get(&state, "/api/profiles").await.json();
    assert_eq!(profiles.as_array().unwrap().len(), 2);
    assert_eq!(profiles[0]["id"], default.as_str());
    assert_eq!(profiles[1], child);

    for (body, field) in [
        (
            json!({ "display_name": "  ", "kind": "child" }),
            "display_name",
        ),
        (
            json!({ "display_name": "A", "kind": "child", "birth_date": "2015-02-29" }),
            "birth_date",
        ),
        (json!({ "display_name": "A", "kind": "robot" }), "body"),
    ] {
        let reply = post(body).await;
        assert_eq!(reply.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            reply.json(),
            json!({ "code": "invalid_request", "field": field })
        );
    }

    // An adult photographs the child's drawing: the child is the artist, the adult the importer.
    let source = png(20, 20);
    let created = upload_as(&state, child_id, "a.png", &source).await.json();
    assert_eq!(created["artist_id"], child_id);
    assert_eq!(created["created_by"], default.as_str());

    // The child uploads a digital work themselves.
    let body = multipart(
        &[("origin", "digital"), ("artist_id", child_id)],
        Some(("b.png", &png(21, 21))),
    );
    let mut request = upload_request(body);
    request
        .headers_mut()
        .insert("x-drawtrail-profile", child_id.parse().unwrap());
    let own = send(&state, request).await.json();
    assert_eq!(own["created_by"], child_id);
    assert_eq!(own["origin"], "digital");
    assert_eq!(own["pages"][0]["assets"][0]["role"], "render");
    assert_eq!(own["pages"][0]["assets"][0]["imported_by"], child_id);
}

#[tokio::test]
async fn artworks_are_paged_newest_first_filtered_by_artist_and_hide_the_trash() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let default = default_profile(&state).await;
    let other = send(
        &state,
        Request::post("/api/profiles")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({ "display_name": "Other", "kind": "adult" }).to_string(),
            ))
            .unwrap(),
    )
    .await
    .json()["id"]
        .as_str()
        .unwrap()
        .to_owned();

    let mut ids = Vec::new();
    for index in 0..5u32 {
        let artist = if index == 2 { &other } else { &default };
        let reply = upload_as(&state, artist, "a.png", &png(10 + index, 10)).await;
        ids.push(reply.json()["id"].as_str().unwrap().to_owned());
    }
    ids.reverse(); // newest first

    let mut seen = Vec::new();
    let mut cursor: Option<String> = None;
    let mut page_sizes = Vec::new();
    loop {
        let uri = match &cursor {
            Some(cursor) => format!("/api/artworks?limit=2&cursor={cursor}"),
            None => "/api/artworks?limit=2".to_owned(),
        };
        let page = get(&state, &uri).await.json();
        let items = page["items"].as_array().unwrap();
        page_sizes.push(items.len());
        seen.extend(
            items
                .iter()
                .map(|item| item["id"].as_str().unwrap().to_owned()),
        );
        match page["next_cursor"].as_str() {
            Some(next) => cursor = Some(next.to_owned()),
            None => break,
        }
    }
    assert_eq!(page_sizes, [2, 2, 1]);
    assert_eq!(seen, ids);

    let by_other = get(&state, &format!("/api/artworks?artist={other}"))
        .await
        .json();
    assert_eq!(by_other["items"].as_array().unwrap().len(), 1);
    assert_eq!(by_other["items"][0]["id"], ids[2].as_str());

    sqlx::query("UPDATE artwork SET trashed_at = '2026-01-01T00:00:00.000Z' WHERE id = ?1")
        .bind(&ids[0])
        .execute(&state.db)
        .await
        .unwrap();
    let after = get(&state, "/api/artworks").await.json();
    let listed: Vec<&str> = after["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["id"].as_str().unwrap())
        .collect();
    assert_eq!(listed, &ids[1..]);

    for (uri, field) in [
        ("/api/artworks?limit=0", "limit"),
        ("/api/artworks?limit=201", "limit"),
        ("/api/artworks?limit=many", "query"),
        ("/api/artworks?cursor=nonsense", "cursor"),
        ("/api/artworks?artist=nonsense", "artist"),
    ] {
        let reply = get(&state, uri).await;
        assert_eq!(reply.status, StatusCode::BAD_REQUEST, "{uri}");
        assert_eq!(
            reply.json(),
            json!({ "code": "invalid_request", "field": field })
        );
    }
}

#[tokio::test]
async fn unknown_things_are_reported_with_a_code() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let hash = sha256_hex(b"never imported");
    for uri in [
        "/api/nope".to_owned(),
        "/api/artworks/0190a000-0000-7000-8000-000000000000".to_owned(),
        "/api/artworks/not-an-id".to_owned(),
        format!("/api/media/{hash}/original"),
        format!("/api/media/{hash}/thumb"),
        format!("/api/media/{hash}/preview"),
        "/api/media/..%2F..%2Fdrawtrail.sqlite/original".to_owned(),
    ] {
        let reply = get(&state, &uri).await;
        assert_eq!(reply.status, StatusCode::NOT_FOUND, "{uri}");
        assert_eq!(reply.json(), json!({ "code": "not_found" }), "{uri}");
    }
}

#[test]
fn openapi_document_describes_every_route() {
    let document: Value = serde_json::from_str(&drawtrail_server::openapi_json()).unwrap();
    let paths: Vec<&str> = document["paths"]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(
        paths,
        [
            "/api/artworks",
            "/api/artworks/{id}",
            "/api/health",
            "/api/library",
            "/api/media/{sha256}/original",
            "/api/media/{sha256}/preview",
            "/api/media/{sha256}/thumb",
            "/api/profiles",
        ]
    );
    assert!(document["paths"]["/api/artworks"]["post"].is_object());
    assert!(document["components"]["schemas"]["ArtworkDetail"].is_object());
}
