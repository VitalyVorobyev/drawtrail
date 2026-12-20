//! End-to-end tests of the API against a library in a temporary directory.
//! Every image is generated here; no real artwork is used.

mod common;

use axum::{
    body::Body,
    http::{Method, Request, StatusCode, header},
};
use common::*;
use drawtrail_server::AppState;
use serde_json::{Value, json};
use tempfile::TempDir;
use tower::ServiceExt;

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
            "page_id": pages[0]["id"],
            "sha256": hash,
            "width": 64,
            "height": 48,
            "thumbnail_url": format!("/api/media/{hash}/thumb?v=1"),
            "preview_url": format!("/api/media/{hash}/preview?v=1"),
        },
        "is_favorite": false,
        "tag_ids": [],
        "created_at": created["created_at"],
        "trashed_at": null,
        "group_tag": null,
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

/// A HEIC whose stored pixels are turned (as a phone held upright writes them) reports its size
/// as displayed, and its derivatives are upright too.
#[cfg(target_os = "macos")]
#[tokio::test]
async fn heic_orientation_is_applied_to_dimensions_and_derivatives() {
    let dir = TempDir::new().unwrap();
    let jpeg_path = dir.path().join("fixture.jpg");
    let heic_path = dir.path().join("fixture.heic");
    // 80 by 40 stored pixels, "rotate 90 degrees to display".
    std::fs::write(&jpeg_path, jpeg_rotated(80, 40)).unwrap();
    let converted = std::process::Command::new("/usr/bin/sips")
        .args(["-s", "format", "heic"])
        .arg(&jpeg_path)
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
        (Some(40), Some(80))
    );
    let thumb = get(&state, &format!("/api/media/{hash}/thumb")).await;
    assert_eq!(decoded_size(&thumb.body), (40, 80));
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
            "/api/artworks/{id}/assets",
            "/api/artworks/{id}/comments",
            "/api/artworks/{id}/favorite",
            "/api/artworks/{id}/pages",
            "/api/artworks/{id}/pages/order",
            "/api/artworks/{id}/restore",
            "/api/artworks/{id}/story",
            "/api/artworks/{id}/story/revisions",
            "/api/artworks/{id}/tags",
            "/api/assets/{id}",
            "/api/comments/{id}",
            "/api/export",
            "/api/google-photos/auth/start",
            "/api/google-photos/disconnect",
            "/api/google-photos/sessions",
            "/api/google-photos/sessions/{id}",
            "/api/google-photos/status",
            "/api/health",
            "/api/library",
            "/api/media/{sha256}/original",
            "/api/media/{sha256}/preview",
            "/api/media/{sha256}/thumb",
            "/api/pages/{id}",
            "/api/pages/{id}/correction",
            "/api/pages/{id}/preview",
            "/api/pages/{id}/thumb",
            "/api/profiles",
            "/api/profiles/{id}",
            "/api/profiles/{id}/pin",
            "/api/profiles/{id}/verify-pin",
            "/api/sync/originals",
            "/api/sync/pull",
            "/api/sync/revision",
            "/api/sync/snapshot",
            "/api/sync/status",
            "/api/tags",
            "/api/tags/bulk",
            "/api/tags/{id}",
            "/api/tags/{id}/merge",
            "/api/trash",
            "/api/trash/empty",
        ]
    );
    assert!(document["paths"]["/api/artworks"]["post"].is_object());
    assert!(document["components"]["schemas"]["ArtworkDetail"].is_object());
}

/// An upload as the queue on a phone sends it: safe to send again.
async fn upload_skipping(state: &AppState, artist: &str, bytes: &[u8]) -> Reply {
    let fields = [("artist_id", artist), ("on_duplicate", "skip")];
    send(
        state,
        upload_request(multipart(&fields, Some(("retry.png", bytes)))),
    )
    .await
}

fn wall_ids(wall: &Value) -> Vec<String> {
    wall["items"].as_array().unwrap().iter().map(id).collect()
}

#[tokio::test]
async fn a_retried_upload_with_skip_answers_the_existing_work() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let artist = default_profile(&state).await;
    let source = png(36, 24);

    let first = upload_skipping(&state, &artist, &source)
        .await
        .expect(StatusCode::CREATED);
    let again = upload_skipping(&state, &artist, &source).await;
    // The same work, in the shape a new one has, and nothing created.
    let again = again.expect(StatusCode::OK);
    assert_eq!(again["id"], first["id"]);
    assert_eq!(
        again,
        get(&state, &format!("/api/artworks/{}", id(&first)))
            .await
            .json()
    );
    assert_eq!(
        wall_ids(&get(&state, "/api/artworks").await.json()),
        [id(&first)]
    );
    assert_eq!(files_under(&dir.path().join("originals")).len(), 1);
    assert_eq!(files_under(&dir.path().join("staging")).len(), 0);

    // Without the field, or with `keep`, equal bytes still make a new work, as before.
    let kept = upload_as(&state, &artist, "a.png", &source)
        .await
        .expect(StatusCode::CREATED);
    assert_ne!(kept["id"], first["id"]);
    let fields = [("artist_id", artist.as_str()), ("on_duplicate", "keep")];
    let explicit = send(
        &state,
        upload_request(multipart(&fields, Some(("b.png", &source)))),
    )
    .await
    .expect(StatusCode::CREATED);
    assert_ne!(explicit["id"], first["id"]);
    // With several, the oldest answers.
    let oldest = upload_skipping(&state, &artist, &source)
        .await
        .expect(StatusCode::OK);
    assert_eq!(oldest["id"], first["id"]);

    // Any other value is refused before anything is stored.
    for value in ["", "SKIP", "replace"] {
        let fields = [("artist_id", artist.as_str()), ("on_duplicate", value)];
        let reply = send(
            &state,
            upload_request(multipart(&fields, Some(("c.png", &png(5, 5))))),
        )
        .await;
        assert_eq!(reply.status, StatusCode::BAD_REQUEST, "{value:?}");
        assert_eq!(
            reply.json(),
            json!({ "code": "invalid_request", "field": "on_duplicate" })
        );
    }
    assert_eq!(
        get(&state, "/api/artworks").await.json()["items"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert_eq!(files_under(&dir.path().join("originals")).len(), 1);
    assert_eq!(files_under(&dir.path().join("staging")).len(), 0);
}

#[tokio::test]
async fn skip_ignores_works_in_the_trash_and_of_other_artists() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let artist = default_profile(&state).await;
    let other = add_profile(&state, "Generated Sibling", "child").await;
    let source = png(44, 22);

    let first = upload_skipping(&state, &artist, &source)
        .await
        .expect(StatusCode::CREATED);
    call(
        &state,
        Method::DELETE,
        &format!("/api/artworks/{}", id(&first)),
        None,
        None,
    )
    .await
    .expect(StatusCode::OK);
    // A copy in the trash does not count: the work is made again.
    let second = upload_skipping(&state, &artist, &source)
        .await
        .expect(StatusCode::CREATED);
    assert_ne!(second["id"], first["id"]);

    // Equal bytes by another artist are another work.
    let theirs = upload_skipping(&state, &other, &source)
        .await
        .expect(StatusCode::CREATED);
    assert_eq!(theirs["artist_id"], other.as_str());
    assert_ne!(theirs["id"], second["id"]);
    let again = upload_skipping(&state, &other, &source)
        .await
        .expect(StatusCode::OK);
    assert_eq!(again["id"], theirs["id"]);
    assert_eq!(files_under(&dir.path().join("originals")).len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_uploads_of_the_same_bytes_with_skip_make_one_work() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let artist = default_profile(&state).await;
    let source = png(300, 200);

    let tasks: Vec<_> = (0..8)
        .map(|_| {
            let (state, artist, source) = (state.clone(), artist.clone(), source.clone());
            tokio::spawn(async move { upload_skipping(&state, &artist, &source).await })
        })
        .collect();
    let mut created = 0;
    let mut ids = std::collections::BTreeSet::new();
    for task in tasks {
        let reply = task.await.unwrap();
        match reply.status {
            StatusCode::CREATED => created += 1,
            StatusCode::OK => {}
            other => panic!("{other}: {:?}", reply.json()),
        }
        ids.insert(id(&reply.json()));
    }
    assert_eq!(created, 1);
    assert_eq!(ids.len(), 1);
    assert_eq!(
        wall_ids(&get(&state, "/api/artworks").await.json()),
        ids.into_iter().collect::<Vec<_>>()
    );
    state.derivatives.idle().await;
    assert_eq!(files_under(&dir.path().join("staging")).len(), 0);
}

/// A request to add a profile with the given headers.
async fn add_profile_with(state: &AppState, headers: &[(&str, &str)]) -> Reply {
    let mut request =
        Request::post("/api/profiles").header(header::CONTENT_TYPE, "application/json");
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    let body = json!({ "display_name": "Generated", "kind": "child" }).to_string();
    send(state, request.body(Body::from(body)).unwrap()).await
}

#[tokio::test]
async fn writes_from_a_page_of_another_site_are_refused() {
    let dir = TempDir::new().unwrap();
    let mut state = open(&dir).await;
    state.allowed_hosts = drawtrail_server::hosts::AllowedHosts::parse("studio.example.dev");
    let host = "studio.example.dev";

    // The app itself, through a reverse proxy / Cloudflare Tunnel: same origin.
    for headers in [
        vec![("host", host), ("origin", "https://studio.example.dev")],
        vec![
            ("host", "studio.example.dev:443"),
            ("origin", "https://studio.example.dev"),
        ],
        vec![
            ("host", "127.0.0.1:4780"),
            ("x-forwarded-host", host),
            ("origin", "https://Studio.Example.dev"),
        ],
        // The dev server's proxy (apps/web/vite.config.ts).
        vec![
            ("host", "127.0.0.1:4780"),
            ("x-forwarded-host", "localhost:5173"),
            ("origin", "http://localhost:5173"),
        ],
        // curl, the Shortcut, a replica: no Origin at all.
        vec![("host", host)],
        vec![],
    ] {
        add_profile_with(&state, &headers)
            .await
            .expect(StatusCode::CREATED);
    }

    for headers in [
        vec![("host", host), ("origin", "https://elsewhere.example")],
        vec![("host", host), ("origin", "http://studio.example.dev:8080")],
        vec![("host", host), ("origin", "null")],
        vec![("origin", "https://studio.example.dev")],
        vec![
            ("host", "127.0.0.1:4780"),
            ("x-forwarded-host", "localhost:5173"),
            ("origin", "http://localhost:5174"),
        ],
    ] {
        let reply = add_profile_with(&state, &headers).await;
        assert_eq!(reply.status, StatusCode::FORBIDDEN, "{headers:?}");
        assert_eq!(reply.json(), json!({ "code": "foreign_origin" }));
    }
    assert_eq!(
        get(&state, "/api/profiles")
            .await
            .json()
            .as_array()
            .unwrap()
            .len(),
        7
    );

    // An upload from elsewhere is refused before a byte of it is stored.
    let artist = default_profile(&state).await;
    let mut request = upload_request(multipart(
        &[("artist_id", &artist)],
        Some(("a.png", &png(9, 9))),
    ));
    request.headers_mut().insert("host", host.parse().unwrap());
    request
        .headers_mut()
        .insert("origin", "https://elsewhere.example".parse().unwrap());
    send(&state, request)
        .await
        .expect_error(StatusCode::FORBIDDEN, "foreign_origin");
    assert_eq!(files_under(&dir.path().join("staging")).len(), 0);
    assert_eq!(files_under(&dir.path().join("originals")).len(), 0);

    // Reading is never refused.
    let read = Request::get("/api/profiles")
        .header("host", host)
        .header("origin", "https://elsewhere.example")
        .body(Body::empty())
        .unwrap();
    send(&state, read).await.expect(StatusCode::OK);
}

#[tokio::test]
async fn requests_to_a_name_the_server_does_not_answer_to_are_refused() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let refused = |reply: Reply| reply.expect_error(StatusCode::FORBIDDEN, "host_not_allowed");

    // DNS rebinding: a page at evil.example:4780, its name pointed at this machine, sends a
    // matching Origin and Host. Its host is not one of the server's names.
    let rebound = Request::post("/api/profiles")
        .header(header::HOST, "evil.example:4780")
        .header(header::ORIGIN, "http://evil.example:4780")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({ "display_name": "Generated", "kind": "child" }).to_string(),
        ))
        .unwrap();
    refused(send(&state, rebound).await);
    // Reads too, the health check included: the page must not read the library either.
    for uri in [
        "/api/health",
        "/api/profiles",
        "/api/artworks",
        "/api/export",
    ] {
        let read = Request::get(uri)
            .header(header::HOST, "evil.example:4780")
            .body(Body::empty())
            .unwrap();
        refused(send(&state, read).await);
    }
    // A proxy that forwards a foreign name is refused as well, even with an allowed Host.
    let forwarded = Request::get("/api/profiles")
        .header(header::HOST, "127.0.0.1:4780")
        .header("x-forwarded-host", "macbook.local, evil.example")
        .body(Body::empty())
        .unwrap();
    refused(send(&state, forwarded).await);
    // `.ts.net` is no longer allowed by default (ADR 0015).
    let tailscale = Request::get("/api/health")
        .header(header::HOST, "studio.example.ts.net")
        .body(Body::empty())
        .unwrap();
    refused(send(&state, tailscale).await);
    // No host at all (HTTP/1.0) says nothing about where the request was meant to go.
    let response = drawtrail_server::app(state.clone())
        .oneshot(Request::get("/api/health").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);

    // The names it does answer to on loopback bind (no LAN IPs or wildcard `*.local`).
    for host in ["127.0.0.1:4780", "localhost:5173", "[::1]:4780"] {
        let read = Request::get("/api/health")
            .header(header::HOST, host)
            .body(Body::empty())
            .unwrap();
        send(&state, read).await.expect(StatusCode::OK);
    }
    for host in ["192.168.1.20:4780", "macbook.local:4780", "evil.local:4780"] {
        let read = Request::get("/api/health")
            .header(header::HOST, host)
            .body(Body::empty())
            .unwrap();
        refused(send(&state, read).await);
    }
    assert_eq!(
        get(&state, "/api/profiles")
            .await
            .json()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

/// A retry that meets the trash being emptied gets a work that exists, with its file: the one
/// it found (still readable when answered) or a new one.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn skip_racing_an_emptied_trash_answers_a_work_that_exists() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let artist = default_profile(&state).await;
    for round in 0..12u32 {
        let source = png(30 + round, 30);
        let hash = sha256_hex(&source);
        let first = upload_skipping(&state, &artist, &source)
            .await
            .expect(StatusCode::CREATED);
        let purge = {
            let (state, uri) = (state.clone(), format!("/api/artworks/{}", id(&first)));
            tokio::spawn(async move {
                call(&state, Method::DELETE, &uri, None, None)
                    .await
                    .expect(StatusCode::OK);
                call(
                    &state,
                    Method::POST,
                    "/api/trash/empty",
                    None,
                    Some(json!({})),
                )
                .await
                .expect(StatusCode::OK);
            })
        };
        let retry = {
            let (state, artist, source) = (state.clone(), artist.clone(), source.clone());
            tokio::spawn(async move { upload_skipping(&state, &artist, &source).await })
        };
        let reply = retry.await.unwrap();
        purge.await.unwrap();
        let body = reply.json();
        match reply.status {
            // The work it found, read before the trash could be emptied.
            StatusCode::OK => assert_eq!(body["id"], first["id"], "round {round}"),
            // Found nothing alive: a new work, whose file survived the emptying.
            StatusCode::CREATED => {
                assert_ne!(body["id"], first["id"]);
                get(&state, &format!("/api/artworks/{}", id(&body)))
                    .await
                    .expect(StatusCode::OK);
                assert_eq!(
                    get(&state, &format!("/api/media/{hash}/original"))
                        .await
                        .body,
                    source,
                    "round {round}"
                );
            }
            other => panic!("round {round}: {other} {body}"),
        }
    }
    state.derivatives.idle().await;
    assert_eq!(files_under(&dir.path().join("staging")).len(), 0);
}

/// A further page as the queue on a phone sends it: safe to send again.
async fn add_page_skipping(state: &AppState, artwork: &str, bytes: &[u8]) -> Reply {
    post_file(
        state,
        &format!("/api/artworks/{artwork}/pages"),
        &[("on_duplicate", "skip")],
        "page.png",
        bytes,
    )
    .await
}

fn page_count(work: &Value) -> usize {
    work["pages"].as_array().unwrap().len()
}

#[tokio::test]
async fn a_retried_page_with_skip_is_added_once() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let work = id(&upload(&state, &png(40, 30)).await);
    let page = png(30, 40);

    let added = add_page_skipping(&state, &work, &page)
        .await
        .expect(StatusCode::CREATED);
    assert_eq!(page_count(&added), 2);
    // The answer was lost; the phone sends it again: nothing added, the work as it is.
    let again = add_page_skipping(&state, &work, &page)
        .await
        .expect(StatusCode::OK);
    assert_eq!(page_count(&again), 2);
    assert_eq!(
        again,
        get(&state, &format!("/api/artworks/{work}")).await.json()
    );
    // The first page's bytes count too.
    let first = add_page_skipping(&state, &work, &png(40, 30))
        .await
        .expect(StatusCode::OK);
    assert_eq!(page_count(&first), 2);
    assert_eq!(files_under(&dir.path().join("staging")).len(), 0);

    // Without the field, equal bytes still make another page, as before.
    let kept = post_file(
        &state,
        &format!("/api/artworks/{work}/pages"),
        &[],
        "page.png",
        &page,
    )
    .await
    .expect(StatusCode::CREATED);
    assert_eq!(page_count(&kept), 3);

    // Any other value is refused before anything is stored.
    for value in ["", "SKIP", "replace"] {
        let reply = post_file(
            &state,
            &format!("/api/artworks/{work}/pages"),
            &[("on_duplicate", value)],
            "page.png",
            &png(6, 6),
        )
        .await;
        assert_eq!(reply.status, StatusCode::BAD_REQUEST, "{value:?}");
        assert_eq!(
            reply.json(),
            json!({ "code": "invalid_request", "field": "on_duplicate" })
        );
    }
    assert_eq!(
        page_count(&get(&state, &format!("/api/artworks/{work}")).await.json()),
        3
    );
}

#[tokio::test]
async fn skip_for_a_page_looks_only_at_that_work() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let page = png(28, 28);
    let one = id(&upload(&state, &png(41, 31)).await);
    let other = id(&upload(&state, &png(42, 32)).await);

    add_page_skipping(&state, &one, &page)
        .await
        .expect(StatusCode::CREATED);
    // The same bytes in another work do not count.
    let theirs = add_page_skipping(&state, &other, &page)
        .await
        .expect(StatusCode::CREATED);
    assert_eq!(page_count(&theirs), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_retries_of_a_page_with_skip_add_one_page() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let work = id(&upload(&state, &png(50, 40)).await);
    let page = png(320, 200);

    let tasks: Vec<_> = (0..8)
        .map(|_| {
            let (state, work, page) = (state.clone(), work.clone(), page.clone());
            tokio::spawn(async move { add_page_skipping(&state, &work, &page).await })
        })
        .collect();
    let mut created = 0;
    for task in tasks {
        let reply = task.await.unwrap();
        match reply.status {
            StatusCode::CREATED => created += 1,
            StatusCode::OK => {}
            other => panic!("{other}: {:?}", reply.json()),
        }
    }
    assert_eq!(created, 1);
    assert_eq!(
        page_count(&get(&state, &format!("/api/artworks/{work}")).await.json()),
        2
    );
    state.derivatives.idle().await;
    assert_eq!(files_under(&dir.path().join("staging")).len(), 0);
}

#[tokio::test]
async fn restricted_primary_allows_only_configured_writers_and_loopback() {
    use axum::extract::ConnectInfo;
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
    use drawtrail_server::cf_jwt::{CfAccessVerifier, RsaJwk};
    use ring::{
        rand::SystemRandom,
        signature::{RSA_PKCS1_SHA256, RsaKeyPair},
    };
    use std::net::SocketAddr;

    let dir = TempDir::new().unwrap();
    let mut state = open(&dir).await;
    state.allowed_hosts = drawtrail_server::hosts::AllowedHosts::parse("drawtrail.example.dev");
    state.write_access = drawtrail_server::access::WriteAccess::from_all_lists(
        "parent@example.com, artist@example.com",
        "shortcut-token-1",
        "upload-token-1",
        "replica-token-2",
    );
    let live_work = upload(&state, &png(20, 20)).await;
    let artwork_id = id(&live_work);
    let live_image_sha = live_work["pages"][0]["assets"][0]["sha256"]
        .as_str()
        .unwrap()
        .to_owned();
    let live_audio = post_file(
        &state,
        &format!("/api/artworks/{artwork_id}/assets"),
        &[("role", "audio")],
        "story.wav",
        &wav(2),
    )
    .await
    .expect(StatusCode::CREATED);
    let live_audio_sha = live_audio["sha256"].as_str().unwrap().to_owned();
    let mut video = b"\0\0\0\x18ftypisom\0\0\x02\0isomiso2".to_vec();
    video.extend_from_slice(&[7; 200]);
    let live_timelapse = post_file(
        &state,
        &format!("/api/artworks/{artwork_id}/assets"),
        &[("role", "timelapse")],
        "t.mp4",
        &video,
    )
    .await
    .expect(StatusCode::CREATED);
    let live_timelapse_sha = live_timelapse["sha256"].as_str().unwrap().to_owned();
    let live_project = post_file(
        &state,
        &format!("/api/artworks/{artwork_id}/assets"),
        &[("role", "native_source")],
        "proj.bin",
        b"opaque project bytes",
    )
    .await
    .expect(StatusCode::CREATED);
    let live_project_sha = live_project["sha256"].as_str().unwrap().to_owned();

    // A trashed artwork with its own unique image bytes.
    let trashed_work = upload(&state, &png(23, 29)).await;
    let trashed_id = id(&trashed_work);
    let trashed_page_id = id(&trashed_work["pages"][0]);
    let trashed_sha = trashed_work["pages"][0]["assets"][0]["sha256"]
        .as_str()
        .unwrap()
        .to_owned();
    call(
        &state,
        Method::DELETE,
        &format!("/api/artworks/{trashed_id}"),
        None,
        None,
    )
    .await
    .expect(StatusCode::OK);

    let refused = |reply: Reply| reply.expect_error(StatusCode::FORBIDDEN, "read_only_access");

    let send_as = |method: Method, uri: &str, headers: &[(&str, &str)], body: Option<Value>| {
        let mut req = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            req = req.header(*name, *value);
        }
        let body = match body {
            Some(value) => {
                req = req.header(header::CONTENT_TYPE, "application/json");
                Body::from(value.to_string())
            }
            None => Body::empty(),
        };
        send(&state, req.body(body).unwrap())
    };

    // Read-only visitor: can browse live works and derivatives, cannot mutate, read export/trash/sync,
    // see trashed works/media, or download raw image/project originals.
    let guest = [
        ("host", "drawtrail.example.dev"),
        ("cf-access-authenticated-user-email", "guest@example.com"),
    ];
    let guest_lib = send_as(Method::GET, "/api/library", &guest, None).await;
    assert_eq!(guest_lib.status, StatusCode::OK);
    assert_eq!(
        guest_lib.headers.get(header::CACHE_CONTROL).unwrap(),
        "private, no-store"
    );
    assert_eq!(
        guest_lib
            .headers
            .get(header::X_CONTENT_TYPE_OPTIONS)
            .unwrap(),
        "nosniff"
    );
    assert_eq!(
        guest_lib.headers.get(header::X_FRAME_OPTIONS).unwrap(),
        "DENY"
    );
    assert_eq!(
        guest_lib.headers.get(header::REFERRER_POLICY).unwrap(),
        "no-referrer"
    );
    assert_eq!(guest_lib.json()["role"], "primary");
    assert_eq!(guest_lib.json()["can_write"], false);

    // JSON endpoints default to `private, no-store` and baseline CSP.
    for uri in ["/api/artworks", "/api/tags", "/api/profiles"] {
        let reply = send_as(Method::GET, uri, &guest, None).await;
        reply.expect(StatusCode::OK);
        assert_eq!(
            reply.headers.get(header::CACHE_CONTROL).unwrap(),
            "private, no-store",
            "{uri}"
        );
        assert_eq!(
            reply.headers.get(header::CONTENT_SECURITY_POLICY).unwrap(),
            "default-src 'none'; frame-ancestors 'none'",
            "{uri}"
        );
    }
    // Live derivatives, audio, and timelapse remain accessible to read-only visitors.
    send_as(
        Method::GET,
        &format!("/api/media/{live_image_sha}/thumb"),
        &guest,
        None,
    )
    .await
    .expect(StatusCode::OK);
    send_as(
        Method::GET,
        &format!("/api/media/{live_image_sha}/preview"),
        &guest,
        None,
    )
    .await
    .expect(StatusCode::OK);
    send_as(
        Method::GET,
        &format!("/api/media/{live_audio_sha}/original"),
        &guest,
        None,
    )
    .await
    .expect(StatusCode::OK);
    send_as(
        Method::GET,
        &format!("/api/media/{live_timelapse_sha}/original"),
        &guest,
        None,
    )
    .await
    .expect(StatusCode::OK);
    // Raw image originals (EXIF/GPS) and native_source project files are blocked for read-only visitors.
    refused(
        send_as(
            Method::GET,
            &format!("/api/media/{live_image_sha}/original"),
            &guest,
            None,
        )
        .await,
    );
    refused(
        send_as(
            Method::GET,
            &format!("/api/media/{live_project_sha}/original"),
            &guest,
            None,
        )
        .await,
    );
    // Trashed artwork details, comments, story revisions, page derivatives, and trashed-only media return 404.
    for uri in [
        format!("/api/artworks/{trashed_id}"),
        format!("/api/artworks/{trashed_id}/comments"),
        format!("/api/artworks/{trashed_id}/story/revisions"),
        format!("/api/pages/{trashed_page_id}/thumb"),
        format!("/api/pages/{trashed_page_id}/preview"),
        format!("/api/media/{trashed_sha}/thumb"),
        format!("/api/media/{trashed_sha}/preview"),
        format!("/api/media/{trashed_sha}/original"),
    ] {
        send_as(Method::GET, &uri, &guest, None)
            .await
            .expect_error(StatusCode::NOT_FOUND, "not_found");
    }

    // Forged `Cf-Access-Client-Id` alongside a read-only email MUST NOT bypass `/api/sync/*`.
    let guest_with_forged_token = [
        ("host", "drawtrail.example.dev"),
        ("cf-access-authenticated-user-email", "guest@example.com"),
        ("cf-access-client-id", "replica-token-2"),
    ];
    for uri in [
        "/api/sync/snapshot",
        "/api/sync/originals",
        "/api/sync/revision",
    ] {
        refused(send_as(Method::GET, uri, &guest_with_forged_token, None).await);
    }

    // Unknown service token is refused on `/api/sync/*`.
    let unknown_token = [
        ("host", "drawtrail.example.dev"),
        ("cf-access-client-id", "unknown-token"),
    ];
    refused(send_as(Method::GET, "/api/sync/snapshot", &unknown_token, None).await);
    refused(send_as(Method::GET, "/api/sync/originals", &unknown_token, None).await);

    for (method, uri, body) in [
        (
            Method::POST,
            "/api/profiles",
            Some(json!({ "display_name": "Guest", "kind": "child" })),
        ),
        (
            Method::PUT,
            &format!("/api/artworks/{artwork_id}/favorite"),
            None,
        ),
        (
            Method::POST,
            &format!("/api/artworks/{artwork_id}/comments"),
            Some(json!({ "text": "Nice!" })),
        ),
        (Method::GET, "/api/export", None),
        (Method::GET, "/api/trash", None),
        (Method::GET, "/api/sync/revision", None),
        (Method::GET, "/api/sync/snapshot", None),
    ] {
        refused(send_as(method, uri, &guest, body).await);
    }

    // Upload by read-only visitor is refused before storing anything.
    let artist = default_profile(&state).await;
    let mut upload_req = upload_request(multipart(
        &[("artist_id", &artist)],
        Some(("guest.png", &png(8, 8))),
    ));
    upload_req
        .headers_mut()
        .insert("host", "drawtrail.example.dev".parse().unwrap());
    upload_req.headers_mut().insert(
        "cf-access-authenticated-user-email",
        "guest@example.com".parse().unwrap(),
    );
    refused(send(&state, upload_req).await);

    // Configured writer (case-insensitive email): full access including raw originals and sandbox headers.
    let parent = [
        ("host", "drawtrail.example.dev"),
        ("cf-access-authenticated-user-email", "Parent@Example.com"),
    ];
    assert_eq!(
        send_as(Method::GET, "/api/library", &parent, None)
            .await
            .json()["can_write"],
        true
    );
    let proj_dl = send_as(
        Method::GET,
        &format!("/api/media/{live_project_sha}/original"),
        &parent,
        None,
    )
    .await;
    assert_eq!(proj_dl.status, StatusCode::OK);
    assert_eq!(
        proj_dl
            .headers
            .get(header::CONTENT_SECURITY_POLICY)
            .unwrap(),
        "default-src 'none'; sandbox; frame-ancestors 'none'"
    );
    assert_eq!(
        proj_dl.headers.get(header::CONTENT_DISPOSITION).unwrap(),
        "attachment"
    );
    send_as(
        Method::POST,
        "/api/profiles",
        &parent,
        Some(json!({ "display_name": "Writer", "kind": "child" })),
    )
    .await
    .expect(StatusCode::CREATED);
    send_as(Method::GET, "/api/trash", &parent, None)
        .await
        .expect(StatusCode::OK);
    send_as(Method::GET, "/api/export", &parent, None)
        .await
        .expect(StatusCode::OK);
    send_as(
        Method::GET,
        &format!("/api/artworks/{trashed_id}"),
        &parent,
        None,
    )
    .await
    .expect(StatusCode::OK);

    // Configured writer service token: full write access.
    let writer_token = [
        ("host", "drawtrail.example.dev"),
        ("cf-access-client-id", "shortcut-token-1"),
    ];
    assert_eq!(
        send_as(Method::GET, "/api/library", &writer_token, None)
            .await
            .json()["can_write"],
        true
    );
    send_as(
        Method::POST,
        "/api/profiles",
        &writer_token,
        Some(json!({ "display_name": "Shortcut", "kind": "child" })),
    )
    .await
    .expect(StatusCode::CREATED);

    // Upload-only service token (iPhone Shortcut): can upload artworks and pages, nothing else.
    let upload_token = [
        ("host", "drawtrail.example.dev"),
        ("cf-access-client-id", "upload-token-1"),
    ];
    assert_eq!(
        send_as(Method::GET, "/api/library", &upload_token, None)
            .await
            .json()["can_write"],
        false
    );
    let mut shortcut_upload = upload_request(multipart(
        &[("artist_id", &artist)],
        Some(("shortcut.png", &png(9, 9))),
    ));
    shortcut_upload
        .headers_mut()
        .insert("host", "drawtrail.example.dev".parse().unwrap());
    shortcut_upload
        .headers_mut()
        .insert("cf-access-client-id", "upload-token-1".parse().unwrap());
    let created_id = id(&send(&state, shortcut_upload)
        .await
        .expect(StatusCode::CREATED));
    let mut shortcut_page = upload_to(
        &format!("/api/artworks/{created_id}/pages"),
        multipart(&[], Some(("page2.png", &png(10, 10)))),
    );
    shortcut_page
        .headers_mut()
        .insert("host", "drawtrail.example.dev".parse().unwrap());
    shortcut_page
        .headers_mut()
        .insert("cf-access-client-id", "upload-token-1".parse().unwrap());
    send(&state, shortcut_page)
        .await
        .expect(StatusCode::CREATED);
    for (method, uri, body) in [
        (
            Method::POST,
            "/api/profiles",
            Some(json!({ "display_name": "Nope", "kind": "child" })),
        ),
        (Method::DELETE, &format!("/api/artworks/{created_id}"), None),
        (Method::POST, "/api/trash/empty", Some(json!({}))),
        (Method::GET, "/api/export", None),
        (Method::GET, "/api/sync/snapshot", None),
    ] {
        refused(send_as(method, uri, &upload_token, body).await);
    }

    // Configured replica service token: can sync & fetch raw originals (including trashed), nothing else.
    let replica_token = [
        ("host", "drawtrail.example.dev"),
        ("cf-access-client-id", "replica-token-2"),
    ];
    assert_eq!(
        send_as(Method::GET, "/api/library", &replica_token, None)
            .await
            .json()["can_write"],
        false
    );
    send_as(Method::GET, "/api/sync/revision", &replica_token, None)
        .await
        .expect(StatusCode::OK);
    send_as(Method::GET, "/api/sync/originals", &replica_token, None)
        .await
        .expect(StatusCode::OK);
    send_as(Method::GET, "/api/sync/snapshot", &replica_token, None)
        .await
        .expect(StatusCode::OK);
    send_as(
        Method::GET,
        &format!("/api/media/{trashed_sha}/original"),
        &replica_token,
        None,
    )
    .await
    .expect(StatusCode::OK);
    refused(
        send_as(
            Method::POST,
            "/api/profiles",
            &replica_token,
            Some(json!({ "display_name": "Nope", "kind": "child" })),
        )
        .await,
    );
    refused(send_as(Method::GET, "/api/export", &replica_token, None).await);
    refused(send_as(Method::GET, "/api/trash", &replica_token, None).await);

    // Direct loopback without Cloudflare headers: stays writable.
    let local = [("host", "127.0.0.1:4780")];
    assert_eq!(
        send_as(Method::GET, "/api/library", &local, None)
            .await
            .json()["can_write"],
        true
    );
    send_as(
        Method::POST,
        "/api/profiles",
        &local,
        Some(json!({ "display_name": "Local", "kind": "child" })),
    )
    .await
    .expect(StatusCode::CREATED);

    // Non-loopback TCP peer spoofing `Host: 127.0.0.1:4780` is treated as read-only.
    let mut spoofed_peer = Request::get("/api/library")
        .header(header::HOST, "127.0.0.1:4780")
        .body(Body::empty())
        .unwrap();
    spoofed_peer
        .extensions_mut()
        .insert(ConnectInfo(SocketAddr::from(([192, 168, 1, 50], 12345))));
    assert_eq!(send(&state, spoofed_peer).await.json()["can_write"], false);
    let mut spoofed_write = Request::post("/api/profiles")
        .header(header::HOST, "127.0.0.1:4780")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({ "display_name": "Spoof", "kind": "child" }).to_string(),
        ))
        .unwrap();
    spoofed_write
        .extensions_mut()
        .insert(ConnectInfo(SocketAddr::from(([192, 168, 1, 50], 12345))));
    refused(send(&state, spoofed_write).await);

    // JWT-enabled primary: fails closed with 401 on missing/invalid JWT; trusts verified claims over raw headers.
    let pair = RsaKeyPair::from_pkcs8(include_bytes!("common/test_rsa_2048.pk8")).unwrap();
    let jwk = RsaJwk::from_pkcs1_der("k1", pair.public().as_ref()).unwrap();
    let issuer = "https://family.cloudflareaccess.com";
    let aud = "test-aud";
    let sign = |payload: Value| {
        let h = URL_SAFE_NO_PAD
            .encode(serde_json::to_vec(&json!({ "alg": "RS256", "kid": "k1" })).unwrap());
        let p = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&payload).unwrap());
        let input = format!("{h}.{p}");
        let mut sig = vec![0u8; pair.public().modulus_len()];
        pair.sign(
            &RSA_PKCS1_SHA256,
            &SystemRandom::new(),
            input.as_bytes(),
            &mut sig,
        )
        .unwrap();
        format!("{input}.{}", URL_SAFE_NO_PAD.encode(sig))
    };
    let exp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
        + 300;
    state.cf_access = Some(std::sync::Arc::new(CfAccessVerifier::with_static_keys(
        issuer.to_owned(),
        aud.to_owned(),
        vec![jwk],
    )));
    let send_as = |method: Method, uri: &str, headers: &[(&str, &str)], body: Option<Value>| {
        let mut req = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            req = req.header(*name, *value);
        }
        let body = match body {
            Some(value) => {
                req = req.header(header::CONTENT_TYPE, "application/json");
                Body::from(value.to_string())
            }
            None => Body::empty(),
        };
        send(&state, req.body(body).unwrap())
    };

    // Missing or invalid JWT on proxied request -> 401 auth_required.
    send_as(
        Method::GET,
        "/api/library",
        &[("host", "drawtrail.example.dev")],
        None,
    )
    .await
    .expect_error(StatusCode::UNAUTHORIZED, "auth_required");
    send_as(
        Method::GET,
        "/api/library",
        &[
            ("host", "drawtrail.example.dev"),
            ("cf-access-jwt-assertion", "bad.jwt.value"),
        ],
        None,
    )
    .await
    .expect_error(StatusCode::UNAUTHORIZED, "auth_required");

    // Valid JWT for parent grants write access even without raw email header.
    let parent_jwt = sign(json!({
        "iss": issuer,
        "aud": aud,
        "exp": exp,
        "email": "parent@example.com"
    }));
    assert_eq!(
        send_as(
            Method::GET,
            "/api/library",
            &[
                ("host", "drawtrail.example.dev"),
                ("cf-access-jwt-assertion", &parent_jwt),
            ],
            None,
        )
        .await
        .json()["can_write"],
        true
    );

    // Valid JWT for guest overrides a spoofed raw `Cf-Access-Authenticated-User-Email: parent@example.com`.
    let guest_jwt = sign(json!({
        "iss": issuer,
        "aud": aud,
        "exp": exp,
        "email": "guest@example.com"
    }));
    assert_eq!(
        send_as(
            Method::GET,
            "/api/library",
            &[
                ("host", "drawtrail.example.dev"),
                ("cf-access-authenticated-user-email", "parent@example.com"),
                ("cf-access-jwt-assertion", &guest_jwt),
            ],
            None,
        )
        .await
        .json()["can_write"],
        false
    );

    // Valid JWT for replica service token (`common_name`) allows `/api/sync/revision`.
    let replica_jwt = sign(json!({
        "iss": issuer,
        "aud": aud,
        "exp": exp,
        "common_name": "replica-token-2"
    }));
    send_as(
        Method::GET,
        "/api/sync/revision",
        &[
            ("host", "drawtrail.example.dev"),
            ("cf-access-jwt-assertion", &replica_jwt),
        ],
        None,
    )
    .await
    .expect(StatusCode::OK);

    // Direct loopback without CF headers continues to work without a JWT.
    assert_eq!(
        send_as(Method::GET, "/api/library", &local, None)
            .await
            .json()["can_write"],
        true
    );
}

/// Builds a synthetic JPEG carrying an EXIF APP1 `DateTimeOriginal` tag (big-endian, like iPhones).
fn jpeg_with_exif_date(exif_dt: &str) -> Vec<u8> {
    let mut raw = Vec::new();
    let img = image::RgbImage::from_pixel(4, 4, image::Rgb([120, 140, 160]));
    img.write_to(
        &mut std::io::Cursor::new(&mut raw),
        image::ImageFormat::Jpeg,
    )
    .unwrap();
    let mut dt = exif_dt.as_bytes().to_vec();
    dt.push(0);
    // Big-endian TIFF: header(8) + IFD0(2+12+4=18 -> 26) + ExifIFD(2+12+4=18 -> 44) + dt
    let mut tiff = b"MM".to_vec();
    tiff.extend_from_slice(&42u16.to_be_bytes());
    tiff.extend_from_slice(&8u32.to_be_bytes());
    // IFD0: 1 entry (ExifIFD pointer at 26)
    tiff.extend_from_slice(&1u16.to_be_bytes());
    tiff.extend_from_slice(&0x8769u16.to_be_bytes());
    tiff.extend_from_slice(&4u16.to_be_bytes());
    tiff.extend_from_slice(&1u32.to_be_bytes());
    tiff.extend_from_slice(&26u32.to_be_bytes());
    tiff.extend_from_slice(&0u32.to_be_bytes());
    // ExifIFD: 1 entry (DateTimeOriginal at 44)
    tiff.extend_from_slice(&1u16.to_be_bytes());
    tiff.extend_from_slice(&0x9003u16.to_be_bytes());
    tiff.extend_from_slice(&2u16.to_be_bytes());
    tiff.extend_from_slice(&(dt.len() as u32).to_be_bytes());
    tiff.extend_from_slice(&44u32.to_be_bytes());
    tiff.extend_from_slice(&0u32.to_be_bytes());
    tiff.extend_from_slice(&dt);

    let mut payload = b"Exif\0\0".to_vec();
    payload.extend_from_slice(&tiff);
    let seg_len = u16::try_from(payload.len() + 2).unwrap();
    let mut out = raw[..2].to_vec();
    out.extend_from_slice(&[0xff, 0xe1]);
    out.extend_from_slice(&seg_len.to_be_bytes());
    out.extend_from_slice(&payload);
    out.extend_from_slice(&raw[2..]);
    out
}

#[tokio::test]
async fn exif_capture_date_is_saved_on_import_and_backfilled_without_overwriting() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let artist = default_profile(&state).await;

    // 1. JPEG with EXIF DateTimeOriginal auto-fills created_date and capture_metadata.
    let exif_jpg = jpeg_with_exif_date("2024:07:15 14:30:00");
    let created = send(
        &state,
        upload_request(multipart(
            &[("artist_id", &artist)],
            Some(("photo.jpg", &exif_jpg)),
        )),
    )
    .await
    .expect(StatusCode::CREATED);
    assert_eq!(
        created["created_date"],
        json!({ "value": "2024-07-15", "precision": "day" })
    );
    let exif_work_id = id(&created);
    let stored_meta: Option<String> =
        sqlx::query_scalar("SELECT capture_metadata FROM media_asset WHERE page_id = ?1 LIMIT 1")
            .bind(created["pages"][0]["id"].as_str().unwrap())
            .fetch_one(&state.db)
            .await
            .unwrap();
    let stored_meta: Value = serde_json::from_str(&stored_meta.expect("capture metadata")).unwrap();
    assert_eq!(stored_meta["source"], "exif");
    assert_eq!(stored_meta["date"], "2024-07-15");
    assert_eq!(stored_meta["taken_at"], "2024-07-15T14:30:00");

    // Date remains editable / clearable to unknown.
    let cleared = call(
        &state,
        Method::PATCH,
        &format!("/api/artworks/{exif_work_id}"),
        None,
        Some(json!({ "created_date": { "value": null, "precision": "unknown" } })),
    )
    .await
    .expect(StatusCode::OK);
    assert_eq!(
        cleared["created_date"],
        json!({ "value": null, "precision": "unknown" })
    );

    // 2. PNG without EXIF stays unknown (import time is never used).
    let plain = upload(&state, &png(6, 6)).await;
    assert_eq!(
        plain["created_date"],
        json!({ "value": null, "precision": "unknown" })
    );

    // 3. Simulate pre-EXIF library rows: one undated, one already set to year 2022.
    let dated_jpg = jpeg_with_exif_date("2024:03:11 09:00:00");
    let dated = send(
        &state,
        upload_request(multipart(
            &[("artist_id", &artist)],
            Some(("old.jpg", &dated_jpg)),
        )),
    )
    .await
    .expect(StatusCode::CREATED);
    let dated_id = id(&dated);
    call(
        &state,
        Method::PATCH,
        &format!("/api/artworks/{dated_id}"),
        None,
        Some(json!({ "created_date": { "value": "2022", "precision": "year" } })),
    )
    .await
    .expect(StatusCode::OK);
    sqlx::query("UPDATE media_asset SET capture_metadata = NULL")
        .execute(&state.db)
        .await
        .unwrap();
    state.close().await;

    // Run backfill-dates: populates both assets' metadata, dates only the unknown artwork.
    let (report, ok) =
        drawtrail_server::cli::run(drawtrail_server::cli::Command::BackfillDates, dir.path()).await;
    assert!(ok, "{report}");
    assert_eq!(report["assets_updated"], 2);
    assert_eq!(report["artworks_dated"], 1);

    // Re-running is a no-op.
    let (again, ok) =
        drawtrail_server::cli::run(drawtrail_server::cli::Command::BackfillDates, dir.path()).await;
    assert!(ok, "{again}");
    assert_eq!(again["assets_updated"], 0);
    assert_eq!(again["artworks_dated"], 0);

    let reopened = open(&dir).await;
    assert_eq!(
        get(&reopened, &format!("/api/artworks/{exif_work_id}"))
            .await
            .json()["created_date"],
        json!({ "value": "2024-07-15", "precision": "day" })
    );
    assert_eq!(
        get(&reopened, &format!("/api/artworks/{dated_id}"))
            .await
            .json()["created_date"],
        json!({ "value": "2022", "precision": "year" })
    );
    reopened.close().await;
}
