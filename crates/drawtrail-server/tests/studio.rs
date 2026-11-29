//! End-to-end tests of the Studio API (M1): details, pages, corrections, favourites, tags,
//! stories, comments, trash and profiles. Libraries live in temporary directories.

mod common;

use axum::http::{Method, StatusCode, header};
use common::*;
use drawtrail_server::AppState;
use serde_json::{Value, json};
use tempfile::TempDir;

const UNKNOWN_ID: &str = "0190a000-0000-7000-8000-000000000000";

async fn patch(state: &AppState, uri: &str, body: Value) -> Reply {
    call(state, Method::PATCH, uri, None, Some(body)).await
}

async fn put(state: &AppState, uri: &str, body: Value) -> Reply {
    call(state, Method::PUT, uri, None, Some(body)).await
}

async fn post(state: &AppState, uri: &str, body: Value) -> Reply {
    call(state, Method::POST, uri, None, Some(body)).await
}

async fn delete(state: &AppState, uri: &str) -> Reply {
    call(state, Method::DELETE, uri, None, None).await
}

async fn detail(state: &AppState, artwork_id: &str) -> Value {
    get(state, &format!("/api/artworks/{artwork_id}"))
        .await
        .expect(StatusCode::OK)
}

/// IDs of the artworks a list request returns, in order.
async fn listed(state: &AppState, uri: &str, profile: Option<&str>) -> Vec<String> {
    let list = call(state, Method::GET, uri, profile, None)
        .await
        .expect(StatusCode::OK);
    list["items"].as_array().unwrap().iter().map(id).collect()
}

fn invalid(reply: &Reply, field: &str) {
    assert_eq!(
        reply.expect(StatusCode::BAD_REQUEST),
        json!({ "code": "invalid_request", "field": field })
    );
}

#[tokio::test]
async fn details_are_edited_field_by_field_and_record_who_changed_them() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let adult = default_profile(&state).await;
    let child = add_profile(&state, "Artist", "child").await;
    let artwork = upload(&state, &png(30, 20)).await;
    let uri = format!("/api/artworks/{}", id(&artwork));
    assert_eq!(artwork["updated_by"], Value::Null);

    let body = json!({
        "title": "  Dragon over the sea ",
        "created_date": { "value": "2024-07", "precision": "month" },
        "medium": "watercolour",
        "state": "in_progress",
        "origin": "mixed",
        "artist_id": child,
        "physical_location": "blue folder",
        "physical_width_mm": 297,
        "physical_height_mm": 210,
    });
    let edited = call(&state, Method::PATCH, &uri, Some(&child), Some(body))
        .await
        .expect(StatusCode::OK);
    assert_eq!(edited["title"], "Dragon over the sea");
    assert_eq!(
        edited["created_date"],
        json!({ "value": "2024-07", "precision": "month" })
    );
    assert_eq!(edited["medium"], "watercolour");
    assert_eq!(edited["state"], "in_progress");
    assert_eq!(edited["origin"], "mixed");
    assert_eq!(edited["artist_id"], child.as_str());
    assert_eq!(edited["physical_location"], "blue folder");
    assert_eq!(edited["physical_width_mm"], 297);
    assert_eq!(edited["physical_height_mm"], 210);
    assert_eq!(edited["updated_by"], child.as_str());
    assert_eq!(edited["created_by"], adult.as_str());
    assert!(edited["updated_at"].as_str() >= artwork["updated_at"].as_str());

    // Absent fields stay; null clears; a year alone and "unknown" are dates too.
    let edited = patch(
        &state,
        &uri,
        json!({ "title": null, "created_date": { "value": "2023", "precision": "year" } }),
    )
    .await
    .expect(StatusCode::OK);
    assert_eq!(edited["title"], Value::Null);
    assert_eq!(edited["medium"], "watercolour");
    assert_eq!(
        edited["created_date"],
        json!({ "value": "2023", "precision": "year" })
    );
    assert_eq!(edited["updated_by"], adult.as_str());
    let edited = patch(
        &state,
        &uri,
        json!({ "created_date": { "precision": "unknown" }, "physical_width_mm": null }),
    )
    .await
    .expect(StatusCode::OK);
    assert_eq!(
        edited["created_date"],
        json!({ "value": null, "precision": "unknown" })
    );
    assert_eq!(edited["physical_width_mm"], Value::Null);

    for (body, field) in [
        (
            json!({ "created_date": { "value": "2024-07", "precision": "day" } }),
            "created_date",
        ),
        (
            json!({ "created_date": { "value": "2024-02-30", "precision": "day" } }),
            "created_date",
        ),
        (
            json!({ "created_date": { "value": "2024", "precision": "unknown" } }),
            "created_date",
        ),
        (json!({ "title": "x".repeat(201) }), "title"),
        (json!({ "physical_width_mm": 0 }), "physical_width_mm"),
        (json!({ "artist_id": "nobody" }), "artist_id"),
        (json!({ "cover_page_id": UNKNOWN_ID }), "cover_page_id"),
        (json!({ "state": "abandoned" }), "body"),
    ] {
        // A valid field sent along must not be written when another one is refused.
        let mut body = body;
        body["medium"] = json!("must not be stored");
        invalid(&patch(&state, &uri, body).await, field);
    }
    let reply = patch(&state, &uri, json!({ "artist_id": UNKNOWN_ID })).await;
    assert_eq!(
        reply.expect(StatusCode::BAD_REQUEST),
        json!({ "code": "unknown_profile", "field": "artist_id" })
    );
    assert_eq!(detail(&state, &id(&artwork)).await, edited);

    patch(
        &state,
        &format!("/api/artworks/{UNKNOWN_ID}"),
        json!({ "title": "x" }),
    )
    .await
    .expect_error(StatusCode::NOT_FOUND, "not_found");

    // Everything survives a restart.
    state.close().await;
    let state = open(&dir).await;
    assert_eq!(detail(&state, &id(&artwork)).await, edited);
}

#[tokio::test]
async fn pages_are_added_ordered_labelled_and_removed() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let artwork = upload(&state, &png(30, 20)).await;
    let artwork_id = id(&artwork);
    let pages_uri = format!("/api/artworks/{artwork_id}/pages");
    let first = id(&artwork["pages"][0]);

    let second_bytes = png(31, 21);
    let reply = post_file(
        &state,
        &pages_uri,
        &[("label", " back ")],
        "b.png",
        &second_bytes,
    )
    .await;
    let with_two = reply.expect(StatusCode::CREATED);
    let pages = with_two["pages"].as_array().unwrap();
    assert_eq!(pages.len(), 2);
    assert_eq!(pages[0]["id"], first.as_str());
    assert_eq!(pages[1]["position"], 1);
    assert_eq!(pages[1]["label"], "back");
    assert_eq!(pages[1]["assets"][0]["sha256"], sha256_hex(&second_bytes));
    assert_eq!(pages[1]["assets"][0]["role"], "original");
    assert_eq!(
        (pages[1]["width"].as_u64(), pages[1]["height"].as_u64()),
        (Some(31), Some(21))
    );
    let second = id(&pages[1]);
    let third = id(&post_file(&state, &pages_uri, &[], "c.png", &png(32, 22))
        .await
        .expect(StatusCode::CREATED)["pages"][2]);

    // A page is an image; anything else is refused and leaves nothing behind.
    let reply = post_file(&state, &pages_uri, &[], "notes.txt", b"not an image").await;
    reply.expect_error(StatusCode::UNSUPPORTED_MEDIA_TYPE, "unsupported_media_type");
    assert_eq!(
        detail(&state, &artwork_id).await["pages"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    // Derivatives of the pages added above are written through staging; let them finish.
    state.derivatives.idle().await;
    assert_eq!(files_under(&dir.path().join("staging")).len(), 0);
    post_file(
        &state,
        &format!("/api/artworks/{UNKNOWN_ID}/pages"),
        &[],
        "c.png",
        &png(5, 5),
    )
    .await
    .expect_error(StatusCode::NOT_FOUND, "not_found");

    // Reorder: every page exactly once.
    let order_uri = format!("/api/artworks/{artwork_id}/pages/order");
    let reordered = put(
        &state,
        &order_uri,
        json!({ "page_ids": [third, first, second] }),
    )
    .await
    .expect(StatusCode::OK);
    let order: Vec<String> = reordered["pages"]
        .as_array()
        .unwrap()
        .iter()
        .map(id)
        .collect();
    assert_eq!(order, [third.clone(), first.clone(), second.clone()]);
    let positions: Vec<u64> = reordered["pages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|page| page["position"].as_u64().unwrap())
        .collect();
    assert_eq!(positions, [0, 1, 2]);
    for bad in [
        json!({ "page_ids": [first, second] }),
        json!({ "page_ids": [first, second, second] }),
        json!({ "page_ids": [first, second, UNKNOWN_ID] }),
    ] {
        invalid(&put(&state, &order_uri, bad).await, "page_ids");
    }

    // Label and cover.
    let labelled = patch(
        &state,
        &format!("/api/pages/{third}"),
        json!({ "label": "cover sheet" }),
    )
    .await
    .expect(StatusCode::OK);
    assert_eq!(labelled["pages"][0]["label"], "cover sheet");
    let cleared = patch(
        &state,
        &format!("/api/pages/{third}"),
        json!({ "label": null }),
    )
    .await
    .expect(StatusCode::OK);
    assert_eq!(cleared["pages"][0]["label"], Value::Null);

    assert_eq!(cleared["cover_page_id"], first.as_str());
    let covered = patch(
        &state,
        &format!("/api/artworks/{artwork_id}"),
        json!({ "cover_page_id": second }),
    )
    .await
    .expect(StatusCode::OK);
    assert_eq!(covered["cover_page_id"], second.as_str());
    let list = get(&state, "/api/artworks").await.json();
    assert_eq!(list["items"][0]["cover"]["page_id"], second.as_str());
    assert_eq!(
        list["items"][0]["cover"]["sha256"],
        sha256_hex(&second_bytes)
    );
    assert_eq!(list["items"][0]["page_count"], 3);

    // Removing the cover page falls back to the first page; positions close up.
    let removed = delete(&state, &format!("/api/pages/{second}"))
        .await
        .expect(StatusCode::OK);
    let order: Vec<String> = removed["pages"]
        .as_array()
        .unwrap()
        .iter()
        .map(id)
        .collect();
    assert_eq!(order, [third.clone(), first.clone()]);
    assert_eq!(removed["pages"][1]["position"], 1);
    assert_eq!(removed["cover_page_id"], Value::Null);
    let list = get(&state, "/api/artworks").await.json();
    assert_eq!(list["items"][0]["cover"]["page_id"], third.as_str());
    // The imported file is not destroyed with the page.
    assert_eq!(
        std::fs::read(original_path(&dir, &sha256_hex(&second_bytes))).unwrap(),
        second_bytes
    );

    delete(&state, &format!("/api/pages/{second}"))
        .await
        .expect_error(StatusCode::NOT_FOUND, "not_found");
    delete(&state, &format!("/api/pages/{first}"))
        .await
        .expect(StatusCode::OK);
    delete(&state, &format!("/api/pages/{third}"))
        .await
        .expect_error(StatusCode::CONFLICT, "last_page");
}

#[tokio::test]
async fn files_that_are_not_images_are_attached_by_role() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let artwork = upload(&state, &png(30, 20)).await;
    let artwork_id = id(&artwork);
    let uri = format!("/api/artworks/{artwork_id}/assets");

    // A project file is opaque bytes.
    let project = b"PROJ\0\x01\x02 layers and strokes".to_vec();
    let reply = post_file(
        &state,
        &uri,
        &[("role", "native_source")],
        "dragon.procreate",
        &project,
    )
    .await;
    let source = reply.expect(StatusCode::CREATED);
    assert_eq!(source["role"], "native_source");
    assert_eq!(source["mime_type"], "application/octet-stream");
    assert_eq!(source["original_filename"], "dragon.procreate");
    assert_eq!(source["size_bytes"], project.len());
    assert_eq!(source["thumbnail_url"], Value::Null);
    let served = get(&state, source["original_url"].as_str().unwrap()).await;
    assert_eq!(served.body, project);
    assert_eq!(
        served.header(header::CONTENT_TYPE),
        "application/octet-stream"
    );
    assert_eq!(served.header(header::X_CONTENT_TYPE_OPTIONS), "nosniff");

    // A time-lapse is a video.
    let mut video = b"\0\0\0\x18ftypisom\0\0\x02\0isomiso2".to_vec();
    video.extend_from_slice(&[7; 200]);
    let timelapse = post_file(&state, &uri, &[("role", "timelapse")], "t.mp4", &video)
        .await
        .expect(StatusCode::CREATED);
    assert_eq!(timelapse["mime_type"], "video/mp4");

    // A recording is served as audio, with ranges, so that it can be played and scrubbed.
    let recording = wav(1);
    let audio = post_file(&state, &uri, &[("role", "audio")], "story.wav", &recording)
        .await
        .expect(StatusCode::CREATED);
    assert_eq!(audio["role"], "audio");
    assert_eq!(audio["mime_type"], "audio/wav");
    let audio_url = audio["original_url"].as_str().unwrap();
    let served = get(&state, audio_url).await;
    assert_eq!(served.header(header::CONTENT_TYPE), "audio/wav");
    assert_eq!(served.header(header::ACCEPT_RANGES), "bytes");
    assert_eq!(served.body, recording);
    let request = axum::http::Request::get(audio_url)
        .header(header::RANGE, "bytes=44-143")
        .body(axum::body::Body::empty())
        .unwrap();
    let part = send(&state, request).await;
    assert_eq!(part.status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(part.body, &recording[44..144]);

    let shown = detail(&state, &artwork_id).await;
    let roles: Vec<&str> = shown["assets"]
        .as_array()
        .unwrap()
        .iter()
        .map(|asset| asset["role"].as_str().unwrap())
        .collect();
    assert_eq!(roles, ["native_source", "timelapse", "audio"]);
    assert_eq!(shown["pages"].as_array().unwrap().len(), 1);

    // Each role checks the content it can check; unknown roles are refused.
    for (role, bytes) in [
        ("audio", &project),
        ("timelapse", &project),
        ("audio", &png(4, 4)),
    ] {
        post_file(&state, &uri, &[("role", role)], "x", bytes)
            .await
            .expect_error(StatusCode::UNSUPPORTED_MEDIA_TYPE, "unsupported_media_type");
    }
    for role in ["original", "render", ""] {
        invalid(
            &post_file(&state, &uri, &[("role", role)], "x", &project).await,
            "role",
        );
    }
    invalid(&post_file(&state, &uri, &[], "x", &project).await, "role");
    assert_eq!(files_under(&dir.path().join("staging")).len(), 0);
    // A new artwork is still made from an image only.
    let artist = default_profile(&state).await;
    upload_as(&state, &artist, "story.wav", &recording)
        .await
        .expect_error(StatusCode::UNSUPPORTED_MEDIA_TYPE, "unsupported_media_type");

    // An attachment can be taken off again; a page image cannot be removed this way.
    let without = delete(&state, &format!("/api/assets/{}", id(&timelapse)))
        .await
        .expect(StatusCode::OK);
    assert_eq!(without["assets"].as_array().unwrap().len(), 2);
    let page_asset = id(&artwork["pages"][0]["assets"][0]);
    delete(&state, &format!("/api/assets/{page_asset}"))
        .await
        .expect_error(StatusCode::NOT_FOUND, "not_found");
}

#[tokio::test]
async fn uploads_report_works_that_already_use_the_same_bytes() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let bytes = png(30, 20);
    let first = upload(&state, &bytes).await;
    assert_eq!(first["duplicate_of"], json!([]));
    assert_eq!(first["pages"][0]["assets"][0]["duplicate_of"], json!([]));

    // Flagged, never merged: the second upload is its own artwork.
    let second = upload(&state, &bytes).await;
    assert_ne!(second["id"], first["id"]);
    assert_eq!(second["duplicate_of"], json!([first["id"]]));
    assert_eq!(
        second["pages"][0]["assets"][0]["duplicate_of"],
        json!([first["id"]])
    );
    assert_eq!(
        detail(&state, &id(&first)).await["duplicate_of"],
        json!([second["id"]])
    );

    // The same bytes as a page of a third work, and as an attachment of it.
    let third = upload(&state, &png(9, 9)).await;
    let third_id = id(&third);
    let reply = post_file(
        &state,
        &format!("/api/artworks/{third_id}/pages"),
        &[],
        "again.png",
        &bytes,
    )
    .await;
    let third = reply.expect(StatusCode::CREATED);
    assert_eq!(third["duplicate_of"], json!([first["id"], second["id"]]));
    assert_eq!(third["pages"][0]["assets"][0]["duplicate_of"], json!([]));
    assert_eq!(
        third["pages"][1]["assets"][0]["duplicate_of"],
        json!([first["id"], second["id"]])
    );
    let recording = wav(2);
    let uri = |artwork: &str| format!("/api/artworks/{artwork}/assets");
    post_file(
        &state,
        &uri(&id(&first)),
        &[("role", "audio")],
        "a.wav",
        &recording,
    )
    .await
    .expect(StatusCode::CREATED);
    let attached = post_file(
        &state,
        &uri(&third_id),
        &[("role", "audio")],
        "a.wav",
        &recording,
    )
    .await
    .expect(StatusCode::CREATED);
    assert_eq!(attached["duplicate_of"], json!([first["id"]]));

    // Works in the trash are not offered as duplicates.
    delete(&state, &format!("/api/artworks/{}", id(&first)))
        .await
        .expect(StatusCode::OK);
    assert_eq!(
        detail(&state, &id(&second)).await["duplicate_of"],
        json!([third_id])
    );
    assert_eq!(files_under(&dir.path().join("originals")).len(), 3);
}

#[tokio::test]
async fn a_correction_recipe_changes_what_is_shown_and_never_the_original() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let source = png(200, 100);
    let hash = sha256_hex(&source);
    let artwork = upload(&state, &source).await;
    let artwork_id = id(&artwork);
    let page_id = id(&artwork["pages"][0]);
    let correction_uri = format!("/api/pages/{page_id}/correction");
    let original = original_path(&dir, &hash);
    let plain_thumb = format!("/api/media/{hash}/thumb?v=1");

    let page = &artwork["pages"][0];
    assert_eq!(page["correction"], Value::Null);
    assert_eq!(page["thumbnail_url"], plain_thumb.as_str());
    assert_eq!(
        (page["width"].as_u64(), page["height"].as_u64()),
        (Some(200), Some(100))
    );

    // Crop the middle 100 x 60 and turn it once: the shown picture is 60 x 100.
    let recipe = json!({
        "corners": [[50, 20], [150, 20], [150, 80], [50, 80]],
        "quarter_turns": 1,
    });
    let corrected = put(&state, &correction_uri, recipe.clone())
        .await
        .expect(StatusCode::OK);
    let page = &corrected["pages"][0];
    assert_eq!(
        page["correction"],
        json!({
            "corners": [[50.0, 20.0], [150.0, 20.0], [150.0, 80.0], [50.0, 80.0]],
            "quarter_turns": 1,
            "version": 1,
        })
    );
    assert_eq!(
        (page["width"].as_u64(), page["height"].as_u64()),
        (Some(60), Some(100))
    );
    let thumb_url = page["thumbnail_url"].as_str().unwrap().to_owned();
    let preview_url = page["preview_url"].as_str().unwrap().to_owned();
    assert!(
        thumb_url.starts_with(&format!("/api/pages/{page_id}/thumb?c=")),
        "{thumb_url}"
    );
    assert!(preview_url.starts_with(&format!("/api/pages/{page_id}/preview?c=")));
    // The asset keeps describing the imported image: the editor works on that.
    let asset = &page["assets"][0];
    assert_eq!(asset["thumbnail_url"], plain_thumb.as_str());
    assert_eq!(
        (asset["width"].as_u64(), asset["height"].as_u64()),
        (Some(200), Some(100))
    );
    assert_eq!(
        corrected["updated_by"],
        default_profile(&state).await.as_str()
    );

    // The wall shows the corrected cover with its size.
    let list = get(&state, "/api/artworks").await.json();
    let cover = &list["items"][0]["cover"];
    assert_eq!(cover["thumbnail_url"], thumb_url.as_str());
    assert_eq!(cover["preview_url"], preview_url.as_str());
    assert_eq!(
        (cover["width"].as_u64(), cover["height"].as_u64()),
        (Some(60), Some(100))
    );
    assert_eq!(cover["sha256"], hash.as_str());

    // The corrected image is warped on the server and cached for as long as the recipe stands.
    for url in [&thumb_url, &preview_url] {
        let reply = get(&state, url).await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.header(header::CONTENT_TYPE), "image/jpeg");
        assert_eq!(
            reply.header(header::CACHE_CONTROL),
            "private, max-age=31536000, immutable"
        );
        assert_eq!(decoded_size(&reply.body), (60, 100));
    }
    // The turn is clockwise: the crop's left edge (little red) becomes the top.
    let thumb = image::load_from_memory(&get(&state, &thumb_url).await.body)
        .unwrap()
        .to_rgb8();
    assert!(thumb.get_pixel(30, 5)[0] < thumb.get_pixel(30, 95)[0]);
    assert!(thumb.get_pixel(55, 50)[1] < thumb.get_pixel(5, 50)[1]);
    // Asked without the recipe key, the answer is the same picture but must be revalidated.
    let unkeyed = get(&state, &format!("/api/pages/{page_id}/thumb")).await;
    assert_eq!(unkeyed.header(header::CACHE_CONTROL), "private, no-cache");
    assert_eq!(decoded_size(&unkeyed.body), (60, 100));
    // `/original` and the plain derivatives are untouched.
    assert_eq!(
        get(&state, &format!("/api/media/{hash}/original"))
            .await
            .body,
        source
    );
    assert_eq!(
        decoded_size(&get(&state, &plain_thumb).await.body),
        (200, 100)
    );
    assert_eq!(std::fs::read(&original).unwrap(), source);

    // Changing the recipe changes the URL; the cache of the old recipe goes.
    let derived = dir.path().join("derived").join(&hash);
    let corrected_files = || {
        files_under(&derived)
            .iter()
            .filter(|path| {
                path.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("corrected-")
            })
            .count()
    };
    assert_eq!(corrected_files(), 2);
    let changed = put(
        &state,
        &correction_uri,
        json!({ "corners": [[10, 5], [190, 15], [180, 95], [20, 90]], "quarter_turns": 0 }),
    )
    .await
    .expect(StatusCode::OK);
    let new_thumb_url = changed["pages"][0]["thumbnail_url"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_ne!(new_thumb_url, thumb_url);
    assert_eq!(corrected_files(), 0);
    let (width, height) = (
        changed["pages"][0]["width"].as_u64().unwrap() as u32,
        changed["pages"][0]["height"].as_u64().unwrap() as u32,
    );
    assert_eq!((width, height), (180, 86));
    assert_eq!(
        decoded_size(&get(&state, &new_thumb_url).await.body),
        (width, height)
    );
    // A stale URL still answers, with the current picture, but is not cached as if it were fixed.
    let stale = get(&state, &thumb_url).await;
    assert_eq!(stale.header(header::CACHE_CONTROL), "private, no-cache");
    assert_eq!(decoded_size(&stale.body), (width, height));
    assert_eq!(std::fs::read(&original).unwrap(), source);

    // Recipes that do not outline a sheet inside the image are refused and change nothing.
    for (body, field) in [
        (
            json!({ "corners": [[0, 0], [201, 0], [200, 100], [0, 100]], "quarter_turns": 0 }),
            "corners",
        ),
        (
            json!({ "corners": [[0, 0], [0, 100], [200, 100], [200, 0]], "quarter_turns": 0 }),
            "corners",
        ),
        (
            json!({ "corners": [[0, 0], [200, 0], [200, 100], [0, 100]], "quarter_turns": 4 }),
            "quarter_turns",
        ),
        (
            json!({ "corners": [[0, 0], [200, 0], [200, 100]], "quarter_turns": 0 }),
            "body",
        ),
        (json!({ "quarter_turns": 0 }), "body"),
    ] {
        invalid(&put(&state, &correction_uri, body).await, field);
    }
    assert_eq!(detail(&state, &artwork_id).await, changed);

    // The recipe survives a restart; the cache does not need to.
    state.close().await;
    std::fs::remove_dir_all(dir.path().join("derived")).unwrap();
    std::fs::create_dir(dir.path().join("derived")).unwrap();
    let state = open(&dir).await;
    assert_eq!(detail(&state, &artwork_id).await, changed);
    assert_eq!(
        decoded_size(&get(&state, &new_thumb_url).await.body),
        (width, height)
    );

    // Reset: the page shows the image as imported again.
    let reset = delete(&state, &correction_uri).await.expect(StatusCode::OK);
    assert_eq!(reset["pages"][0]["correction"], Value::Null);
    assert_eq!(reset["pages"][0]["thumbnail_url"], plain_thumb.as_str());
    assert_eq!(reset["pages"][0]["width"], 200);
    assert_eq!(corrected_files(), 0);
    let list = get(&state, "/api/artworks").await.json();
    assert_eq!(
        list["items"][0]["cover"]["thumbnail_url"],
        plain_thumb.as_str()
    );
    assert_eq!(
        decoded_size(
            &get(&state, &format!("/api/pages/{page_id}/thumb"))
                .await
                .body
        ),
        (200, 100)
    );
    delete(&state, &correction_uri).await.expect(StatusCode::OK);

    // After setting, changing and resetting a recipe the original is byte-identical, and it
    // is still the only file in the store.
    assert_eq!(std::fs::read(&original).unwrap(), source);
    assert!(
        std::fs::metadata(&original)
            .unwrap()
            .permissions()
            .readonly()
    );
    assert_eq!(files_under(&dir.path().join("originals")), [original]);
    assert_eq!(
        get(&state, &format!("/api/media/{hash}/original"))
            .await
            .body,
        source
    );

    for uri in [
        format!("/api/pages/{UNKNOWN_ID}/thumb"),
        format!("/api/pages/{UNKNOWN_ID}/preview"),
        "/api/pages/not-an-id/thumb".to_owned(),
    ] {
        get(&state, &uri)
            .await
            .expect_error(StatusCode::NOT_FOUND, "not_found");
    }
    put(
        &state,
        &format!("/api/pages/{UNKNOWN_ID}/correction"),
        recipe,
    )
    .await
    .expect_error(StatusCode::NOT_FOUND, "not_found");
}

#[tokio::test]
async fn a_recipe_is_in_pixels_of_the_image_after_exif_orientation() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    // Stored 80 x 40, displayed 40 x 80.
    let artwork = upload(&state, &jpeg_rotated(80, 40)).await;
    let page_id = id(&artwork["pages"][0]);
    let uri = format!("/api/pages/{page_id}/correction");

    // The full displayed image is a valid outline; the stored orientation would not be.
    invalid(
        &put(
            &state,
            &uri,
            json!({ "corners": [[0, 0], [80, 0], [80, 40], [0, 40]], "quarter_turns": 0 }),
        )
        .await,
        "corners",
    );
    let corrected = put(
        &state,
        &uri,
        json!({ "corners": [[0, 0], [40, 0], [40, 80], [0, 80]], "quarter_turns": 0 }),
    )
    .await
    .expect(StatusCode::OK);
    let thumb = get(
        &state,
        corrected["pages"][0]["thumbnail_url"].as_str().unwrap(),
    )
    .await;
    assert_eq!(decoded_size(&thumb.body), (40, 80));

    // An image that cannot be measured cannot be corrected.
    let mut broken = png(20, 20);
    broken.truncate(20);
    let unreadable = upload(&state, &broken).await;
    let reply = put(
        &state,
        &format!("/api/pages/{}/correction", id(&unreadable["pages"][0])),
        json!({ "corners": [[0, 0], [10, 0], [10, 10], [0, 10]], "quarter_turns": 0 }),
    )
    .await;
    reply.expect_error(StatusCode::UNPROCESSABLE_ENTITY, "undecodable_image");
}

#[tokio::test]
async fn each_profile_has_its_own_favourites() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let adult = default_profile(&state).await;
    let child = add_profile(&state, "Artist", "child").await;
    let first = id(&upload(&state, &png(10, 10)).await);
    let second = id(&upload(&state, &png(11, 11)).await);
    let favorite = |artwork: &str| format!("/api/artworks/{artwork}/favorite");

    for _ in 0..2 {
        // Marking twice is the same as marking once.
        call(&state, Method::PUT, &favorite(&first), Some(&child), None)
            .await
            .expect(StatusCode::NO_CONTENT);
    }
    call(&state, Method::PUT, &favorite(&second), Some(&adult), None)
        .await
        .expect(StatusCode::NO_CONTENT);

    let as_child = call(&state, Method::GET, "/api/artworks", Some(&child), None)
        .await
        .json();
    assert_eq!(as_child["items"][0]["is_favorite"], false);
    assert_eq!(as_child["items"][1]["is_favorite"], true);
    let as_adult = get(&state, "/api/artworks").await.json();
    assert_eq!(as_adult["items"][0]["is_favorite"], true);
    assert_eq!(as_adult["items"][1]["is_favorite"], false);

    assert_eq!(
        listed(&state, "/api/artworks?favorite=true", Some(&child)).await,
        std::slice::from_ref(&first)
    );
    assert_eq!(
        listed(&state, "/api/artworks?favorite=true", Some(&adult)).await,
        std::slice::from_ref(&second)
    );
    assert_eq!(
        listed(&state, "/api/artworks?favorite=false", Some(&child))
            .await
            .len(),
        2
    );

    let uri = format!("/api/artworks/{first}");
    let shown = call(&state, Method::GET, &uri, Some(&child), None)
        .await
        .json();
    assert_eq!(shown["is_favorite"], true);
    assert_eq!(detail(&state, &first).await["is_favorite"], false);

    call(
        &state,
        Method::DELETE,
        &favorite(&first),
        Some(&child),
        None,
    )
    .await
    .expect(StatusCode::NO_CONTENT);
    call(
        &state,
        Method::DELETE,
        &favorite(&first),
        Some(&child),
        None,
    )
    .await
    .expect(StatusCode::NO_CONTENT);
    assert!(
        listed(&state, "/api/artworks?favorite=true", Some(&child))
            .await
            .is_empty()
    );
    assert_eq!(
        listed(&state, "/api/artworks?favorite=true", Some(&adult)).await,
        [second]
    );

    call(&state, Method::PUT, &favorite(UNKNOWN_ID), None, None)
        .await
        .expect_error(StatusCode::NOT_FOUND, "not_found");
    invalid(&get(&state, "/api/artworks?favorite=maybe").await, "query");
}

#[tokio::test]
async fn tags_are_set_by_label_counted_and_filter_the_wall() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let adult = default_profile(&state).await;
    let child = add_profile(&state, "Artist", "child").await;
    let first = id(&upload(&state, &png(10, 10)).await);
    let second = id(&upload(&state, &png(11, 11)).await);
    let tags = |artwork: &str| format!("/api/artworks/{artwork}/tags");

    let body = json!({ "labels": [" Dragons ", "sea", "dragons"] });
    let tagged = call(&state, Method::PUT, &tags(&first), Some(&child), Some(body))
        .await
        .expect(StatusCode::OK);
    let labels = |artwork: &Value| -> Vec<String> {
        artwork["tags"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tag| tag["label"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(labels(&tagged), ["Dragons", "sea"]);
    // Provenance: a person supplied it, so it is confirmed.
    let dragons = &tagged["tags"][0];
    assert_eq!(dragons["source"], "profile");
    assert_eq!(dragons["source_profile_id"], child.as_str());
    assert_eq!(dragons["confirmed"], true);

    // Another spelling of an existing tag is the same tag, family-wide.
    let other = put(
        &state,
        &tags(&second),
        json!({ "labels": ["DRAGONS", "castle"] }),
    )
    .await
    .expect(StatusCode::OK);
    assert_eq!(labels(&other), ["castle", "Dragons"]);
    assert_eq!(other["tags"][1]["id"], dragons["id"]);
    assert_eq!(other["tags"][1]["source_profile_id"], adult.as_str());

    let all = get(&state, "/api/tags").await.expect(StatusCode::OK);
    let counts: Vec<(&str, u64)> = all
        .as_array()
        .unwrap()
        .iter()
        .map(|tag| {
            (
                tag["label"].as_str().unwrap(),
                tag["artwork_count"].as_u64().unwrap(),
            )
        })
        .collect();
    assert_eq!(counts, [("castle", 1), ("Dragons", 2), ("sea", 1)]);

    assert_eq!(
        listed(&state, "/api/artworks?tag=dragons", None).await,
        [second.clone(), first.clone()]
    );
    assert_eq!(
        listed(&state, "/api/artworks?tag=Sea", None).await,
        std::slice::from_ref(&first)
    );
    assert!(
        listed(&state, "/api/artworks?tag=unicorns", None)
            .await
            .is_empty()
    );
    assert_eq!(listed(&state, "/api/artworks?tag=", None).await.len(), 2);

    // The set is replaced as a whole. A kept tag keeps who added it; a tag nothing carries
    // any more stays in the list until it is deleted.
    let replaced = put(
        &state,
        &tags(&first),
        json!({ "labels": ["dragons", "night"] }),
    )
    .await
    .expect(StatusCode::OK);
    assert_eq!(labels(&replaced), ["Dragons", "night"]);
    assert_eq!(replaced["tags"][0]["source_profile_id"], child.as_str());
    assert_eq!(replaced["tags"][0]["created_at"], dragons["created_at"]);
    assert_eq!(replaced["tags"][1]["source_profile_id"], adult.as_str());
    let all = get(&state, "/api/tags").await.json();
    let names: Vec<&str> = all
        .as_array()
        .unwrap()
        .iter()
        .map(|tag| tag["label"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["castle", "Dragons", "night", "sea"]);
    assert_eq!(all[3]["artwork_count"], 0);
    assert_eq!(all[3]["cover"], Value::Null);

    // Works in the trash are not counted, but keep their tags for undo.
    delete(&state, &format!("/api/artworks/{second}"))
        .await
        .expect(StatusCode::OK);
    let all = get(&state, "/api/tags").await.json();
    assert_eq!(all[0]["label"], "castle");
    assert_eq!(all[0]["artwork_count"], 0);
    assert_eq!(all[1]["artwork_count"], 1);
    assert_eq!(
        listed(&state, "/api/artworks?tag=dragons", None).await,
        std::slice::from_ref(&first)
    );

    for bad in [
        json!({ "labels": ["  "] }),
        json!({ "labels": ["x".repeat(51)] }),
        json!({ "labels": (0..51).map(|n| format!("tag {n}")).collect::<Vec<_>>() }),
    ] {
        invalid(&put(&state, &tags(&first), bad).await, "labels");
    }
    invalid(
        &put(&state, &tags(&first), json!({ "labels": "dragons" })).await,
        "body",
    );
    let cleared = put(&state, &tags(&first), json!({ "labels": [] }))
        .await
        .expect(StatusCode::OK);
    assert_eq!(cleared["tags"], json!([]));
}

#[tokio::test]
async fn the_story_keeps_its_history_and_stays_apart_from_comments() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let adult = default_profile(&state).await;
    let child = add_profile(&state, "Artist", "child").await;
    let artwork = upload(&state, &png(10, 10)).await;
    let artwork_id = id(&artwork);
    assert_eq!(artwork["story"], Value::Null);
    assert_eq!(artwork["comments"], json!([]));
    let story_uri = format!("/api/artworks/{artwork_id}/story");
    let revisions_uri = format!("{story_uri}/revisions");
    let comments_uri = format!("/api/artworks/{artwork_id}/comments");
    let tell = |profile: &'static str, body: Value| {
        let profile = if profile == "child" {
            child.clone()
        } else {
            adult.clone()
        };
        let (state, uri) = (state.clone(), story_uri.clone());
        async move { call(&state, Method::PUT, &uri, Some(&profile), Some(body)).await }
    };

    // The artist tells the story.
    let first = tell(
        "child",
        json!({ "text": " The dragon guards the lighthouse. " }),
    )
    .await
    .expect(StatusCode::OK);
    assert_eq!(first["text"], "The dragon guards the lighthouse.");
    assert_eq!(first["author_id"], child.as_str());
    assert_eq!(first["artwork_id"], artwork_id.as_str());
    assert_eq!(first["audio"], Value::Null);
    assert_eq!(first["revision"], 1);
    assert_eq!(
        get(&state, &revisions_uri).await.expect(StatusCode::OK),
        json!([])
    );

    // Saving the same words again is not an edit.
    let again = tell(
        "child",
        json!({ "text": "The dragon guards the lighthouse." }),
    )
    .await;
    assert_eq!(again.expect(StatusCode::OK), first);

    // Adding a recording is an edit: the previous version is kept exactly.
    let recording = wav(3);
    let audio = post_file(
        &state,
        &format!("/api/artworks/{artwork_id}/assets"),
        &[("role", "audio")],
        "story.wav",
        &recording,
    )
    .await
    .expect(StatusCode::CREATED);
    let second = tell(
        "child",
        json!({ "text": "The dragon guards the lighthouse at night.", "audio_asset_id": audio["id"] }),
    )
    .await
    .expect(StatusCode::OK);
    assert_eq!(second["id"], first["id"]);
    assert_eq!(second["revision"], 2);
    assert_eq!(second["created_at"], first["created_at"]);
    assert_eq!(second["audio"]["id"], audio["id"]);
    assert_eq!(second["audio"]["mime_type"], "audio/wav");
    let played = get(&state, second["audio"]["original_url"].as_str().unwrap()).await;
    assert_eq!(played.body, recording);
    assert_eq!(played.header(header::CONTENT_TYPE), "audio/wav");

    // An adult typing it up is recorded as the author of that version; the recording alone remains.
    let third = tell("adult", json!({ "audio_asset_id": audio["id"] }))
        .await
        .expect(StatusCode::OK);
    assert_eq!(third["revision"], 3);
    assert_eq!(third["text"], Value::Null);
    assert_eq!(third["author_id"], adult.as_str());
    let revisions = get(&state, &revisions_uri).await.expect(StatusCode::OK);
    assert_eq!(
        revisions,
        json!([
            {
                "revision": 1,
                "author_id": child,
                "text": "The dragon guards the lighthouse.",
                "audio": null,
                "written_at": first["updated_at"],
            },
            {
                "revision": 2,
                "author_id": child,
                "text": "The dragon guards the lighthouse at night.",
                "audio": second["audio"],
                "written_at": second["updated_at"],
            },
        ])
    );
    // A recording that a story or its history plays cannot be taken off the artwork.
    delete(&state, &format!("/api/assets/{}", id(&audio)))
        .await
        .expect_error(StatusCode::CONFLICT, "asset_in_use");

    // A story is words or a recording of this artwork.
    let other = upload(&state, &png(12, 12)).await;
    let foreign = post_file(
        &state,
        &format!("/api/artworks/{}/assets", id(&other)),
        &[("role", "audio")],
        "other.wav",
        &wav(4),
    )
    .await
    .expect(StatusCode::CREATED);
    let page_image = &artwork["pages"][0]["assets"][0]["id"];
    for (body, field) in [
        (json!({}), "text"),
        (json!({ "text": "   " }), "text"),
        (json!({ "text": "x".repeat(20_001) }), "text"),
        (
            json!({ "text": "ok", "audio_asset_id": foreign["id"] }),
            "audio_asset_id",
        ),
        (
            json!({ "text": "ok", "audio_asset_id": page_image }),
            "audio_asset_id",
        ),
        (
            json!({ "text": "ok", "audio_asset_id": "nope" }),
            "audio_asset_id",
        ),
        (json!({ "text": 5 }), "body"),
    ] {
        invalid(&tell("child", body).await, field);
    }
    assert_eq!(detail(&state, &artwork_id).await["story"], third);

    // Comments: anyone, each under their own name.
    let comment = |profile: &str, text: &str| {
        let (state, uri, profile) = (state.clone(), comments_uri.clone(), profile.to_owned());
        let body = json!({ "text": text });
        async move { call(&state, Method::POST, &uri, Some(&profile), Some(body)).await }
    };
    let from_adult = comment(&adult, " I love the colours. ")
        .await
        .expect(StatusCode::CREATED);
    let from_child = comment(&child, "Thanks!").await.expect(StatusCode::CREATED);
    assert_eq!(from_adult["text"], "I love the colours.");
    assert_eq!(from_adult["author_id"], adult.as_str());
    assert_eq!(from_adult["artwork_id"], artwork_id.as_str());
    assert!(from_adult["created_at"].is_string() && from_adult["updated_at"].is_string());
    invalid(&comment(&adult, "  ").await, "text");
    invalid(&comment(&adult, &"x".repeat(2001)).await, "text");

    let expected = json!([from_adult, from_child]);
    assert_eq!(
        get(&state, &comments_uri).await.expect(StatusCode::OK),
        expected
    );
    let shown = detail(&state, &artwork_id).await;
    assert_eq!(shown["comments"], expected);
    assert_eq!(shown["story"], third);

    // Only the author deletes a comment.
    let adults_comment = format!("/api/comments/{}", id(&from_adult));
    call(&state, Method::DELETE, &adults_comment, Some(&child), None)
        .await
        .expect_error(StatusCode::FORBIDDEN, "not_author");
    call(&state, Method::DELETE, &adults_comment, Some(&adult), None)
        .await
        .expect(StatusCode::NO_CONTENT);
    call(&state, Method::DELETE, &adults_comment, Some(&adult), None)
        .await
        .expect_error(StatusCode::NOT_FOUND, "not_found");
    assert_eq!(get(&state, &comments_uri).await.json(), json!([from_child]));

    // Story, history and comments survive a restart.
    let before = detail(&state, &artwork_id).await;
    state.close().await;
    let state = open(&dir).await;
    assert_eq!(detail(&state, &artwork_id).await, before);
    assert_eq!(get(&state, &revisions_uri).await.json(), revisions);
}

#[tokio::test]
async fn the_trash_hides_restores_and_is_emptied_by_an_adult_only() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let adult = default_profile(&state).await;
    let child = add_profile(&state, "Artist", "child").await;
    let shared_bytes = png(20, 20);
    let lone_bytes = png(21, 21);
    let keeper = id(&upload(&state, &shared_bytes).await);
    let twin = id(&upload(&state, &shared_bytes).await);
    let lone = id(&upload(&state, &lone_bytes).await);
    let (shared_hash, lone_hash) = (sha256_hex(&shared_bytes), sha256_hex(&lone_bytes));

    // Give the works everything that hangs off an artwork.
    let recording = wav(5);
    for artwork in [&twin, &lone] {
        put(
            &state,
            &format!("/api/artworks/{artwork}/tags"),
            json!({ "labels": ["doomed"] }),
        )
        .await
        .expect(StatusCode::OK);
        put(
            &state,
            &format!("/api/artworks/{artwork}/favorite"),
            json!(null),
        )
        .await;
        post(
            &state,
            &format!("/api/artworks/{artwork}/comments"),
            json!({ "text": "hm" }),
        )
        .await
        .expect(StatusCode::CREATED);
        let audio = post_file(
            &state,
            &format!("/api/artworks/{artwork}/assets"),
            &[("role", "audio")],
            "s.wav",
            &recording,
        )
        .await
        .expect(StatusCode::CREATED);
        let story = format!("/api/artworks/{artwork}/story");
        put(&state, &story, json!({ "text": "one" }))
            .await
            .expect(StatusCode::OK);
        put(
            &state,
            &story,
            json!({ "text": "two", "audio_asset_id": audio["id"] }),
        )
        .await
        .expect(StatusCode::OK);
    }
    // Derivatives of the lone work exist, so that their removal can be seen.
    get(&state, &format!("/api/media/{lone_hash}/thumb"))
        .await
        .expect(StatusCode::OK);
    assert!(dir.path().join("derived").join(&lone_hash).is_dir());

    // Deleting moves to the trash: gone from the wall, intact, listed in the trash.
    let trashed = delete(&state, &format!("/api/artworks/{lone}"))
        .await
        .expect(StatusCode::OK);
    assert!(trashed["trashed_at"].is_string());
    assert_eq!(trashed["story"]["text"], "two");
    assert_eq!(
        listed(&state, "/api/artworks", None).await,
        [twin.clone(), keeper.clone()]
    );
    assert_eq!(
        listed(&state, "/api/trash", None).await,
        std::slice::from_ref(&lone)
    );
    let in_trash = get(&state, "/api/trash").await.json();
    assert_eq!(in_trash["items"][0]["trashed_at"], trashed["trashed_at"]);
    assert_eq!(in_trash["items"][0]["is_favorite"], true);
    // Deleting again changes nothing; a work in the trash is not edited.
    let again = delete(&state, &format!("/api/artworks/{lone}"))
        .await
        .expect(StatusCode::OK);
    assert_eq!(again["trashed_at"], trashed["trashed_at"]);
    patch(
        &state,
        &format!("/api/artworks/{lone}"),
        json!({ "title": "x" }),
    )
    .await
    .expect_error(StatusCode::CONFLICT, "artwork_trashed");
    put(
        &state,
        &format!("/api/artworks/{lone}/story"),
        json!({ "text": "x" }),
    )
    .await
    .expect_error(StatusCode::CONFLICT, "artwork_trashed");

    // Undo.
    let restored = post(
        &state,
        &format!("/api/artworks/{lone}/restore"),
        json!(null),
    )
    .await
    .expect(StatusCode::OK);
    assert_eq!(restored["trashed_at"], Value::Null);
    assert_eq!(restored["comments"], trashed["comments"]);
    assert_eq!(restored["tags"], trashed["tags"]);
    assert_eq!(listed(&state, "/api/artworks", None).await.len(), 3);
    assert!(listed(&state, "/api/trash", None).await.is_empty());

    // Trash both doomed works; only an adult empties the trash.
    for artwork in [&twin, &lone] {
        delete(&state, &format!("/api/artworks/{artwork}"))
            .await
            .expect(StatusCode::OK);
    }
    assert_eq!(
        listed(&state, "/api/trash?limit=1", None).await,
        std::slice::from_ref(&lone)
    );
    let page = get(&state, "/api/trash?limit=1").await.json();
    let next = page["next_cursor"].as_str().unwrap();
    assert_eq!(
        listed(&state, &format!("/api/trash?limit=1&cursor={next}"), None).await,
        std::slice::from_ref(&twin)
    );

    call(
        &state,
        Method::POST,
        "/api/trash/empty",
        Some(&child),
        Some(json!({})),
    )
    .await
    .expect_error(StatusCode::FORBIDDEN, "adult_required");
    invalid(
        &call(&state, Method::POST, "/api/trash/empty", None, None).await,
        "body",
    );

    // With a PIN on the adult profile, the PIN is needed.
    put(
        &state,
        &format!("/api/profiles/{adult}/pin"),
        json!({ "pin": "2468" }),
    )
    .await
    .expect(StatusCode::OK);
    post(&state, "/api/trash/empty", json!({}))
        .await
        .expect_error(StatusCode::FORBIDDEN, "pin_required");
    post(&state, "/api/trash/empty", json!({ "pin": "0000" }))
        .await
        .expect_error(StatusCode::FORBIDDEN, "pin_incorrect");
    assert_eq!(listed(&state, "/api/trash", None).await.len(), 2);
    assert_eq!(files_under(&dir.path().join("originals")).len(), 3);

    let emptied = post(&state, "/api/trash/empty", json!({ "pin": "2468" }))
        .await
        .expect(StatusCode::OK);
    // Two works gone. Of their three files, the picture shared with a living work stays.
    assert_eq!(
        emptied,
        json!({ "artworks_deleted": 2, "files_deleted": 2 })
    );
    assert_eq!(
        files_under(&dir.path().join("originals")),
        [original_path(&dir, &shared_hash)]
    );
    assert_eq!(
        std::fs::read(original_path(&dir, &shared_hash)).unwrap(),
        shared_bytes
    );
    assert!(!dir.path().join("derived").join(&lone_hash).exists());

    // The survivor is whole and its file is served; the deleted works and files are gone.
    assert_eq!(
        listed(&state, "/api/artworks", None).await,
        std::slice::from_ref(&keeper)
    );
    assert!(listed(&state, "/api/trash", None).await.is_empty());
    let survivor = detail(&state, &keeper).await;
    assert_eq!(survivor["duplicate_of"], json!([]));
    assert_eq!(
        get(&state, &format!("/api/media/{shared_hash}/original"))
            .await
            .body,
        shared_bytes
    );
    get(&state, &format!("/api/media/{shared_hash}/thumb"))
        .await
        .expect(StatusCode::OK);
    for uri in [
        format!("/api/artworks/{twin}"),
        format!("/api/artworks/{lone}"),
        format!("/api/artworks/{lone}/comments"),
        format!("/api/media/{lone_hash}/original"),
        format!("/api/media/{}/original", sha256_hex(&recording)),
    ] {
        get(&state, &uri)
            .await
            .expect_error(StatusCode::NOT_FOUND, "not_found");
    }
    // The tag outlives the works that carried it.
    let tags = get(&state, "/api/tags").await.json();
    assert_eq!(tags.as_array().unwrap().len(), 1);
    assert_eq!(tags[0]["label"], "doomed");
    assert_eq!(tags[0]["artwork_count"], 0);
    for table in [
        "favorite",
        "comment",
        "story",
        "story_revision",
        "artwork_tag",
    ] {
        let count: i64 = sqlx_count(&state, table).await;
        assert_eq!(count, 0, "{table}");
    }

    // Emptying an empty trash is fine, and the bytes can be imported again afterwards.
    let nothing = post(&state, "/api/trash/empty", json!({ "pin": "2468" })).await;
    assert_eq!(
        nothing.expect(StatusCode::OK),
        json!({ "artworks_deleted": 0, "files_deleted": 0 })
    );
    let back = upload(&state, &lone_bytes).await;
    assert_eq!(
        get(
            &state,
            back["pages"][0]["assets"][0]["original_url"]
                .as_str()
                .unwrap()
        )
        .await
        .body,
        lone_bytes
    );

    // The library opens cleanly afterwards.
    state.close().await;
    let state = open(&dir).await;
    assert_eq!(listed(&state, "/api/artworks", None).await.len(), 2);
}

async fn sqlx_count(state: &AppState, table: &'static str) -> i64 {
    // Table names here are literals of the test above.
    let sql: &'static str = match table {
        "favorite" => "SELECT COUNT(*) FROM favorite",
        "comment" => "SELECT COUNT(*) FROM comment",
        "story" => "SELECT COUNT(*) FROM story",
        "story_revision" => "SELECT COUNT(*) FROM story_revision",
        "artwork_tag" => "SELECT COUNT(*) FROM artwork_tag",
        "tag" => "SELECT COUNT(*) FROM tag",
        _ => unreachable!(),
    };
    sqlx::query_scalar(sql).fetch_one(&state.db).await.unwrap()
}

#[tokio::test]
async fn profiles_are_edited_and_adults_may_set_a_pin() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let adult = default_profile(&state).await;
    let child = add_profile(&state, "Artist", "child").await;
    let profile = |profile_id: &str| format!("/api/profiles/{profile_id}");

    let edited = patch(
        &state,
        &profile(&child),
        json!({ "display_name": " Young Artist ", "birth_date": "2016-02-29" }),
    )
    .await
    .expect(StatusCode::OK);
    assert_eq!(edited["display_name"], "Young Artist");
    assert_eq!(edited["birth_date"], "2016-02-29");
    assert_eq!(edited["kind"], "child");
    assert_eq!(edited["has_pin"], false);
    let cleared = patch(&state, &profile(&child), json!({ "birth_date": null }))
        .await
        .expect(StatusCode::OK);
    assert_eq!(cleared["birth_date"], Value::Null);
    assert_eq!(cleared["display_name"], "Young Artist");
    for (body, field) in [
        (json!({ "display_name": " " }), "display_name"),
        (json!({ "birth_date": "2015-02-29" }), "birth_date"),
        (json!({ "kind": "robot" }), "body"),
    ] {
        invalid(&patch(&state, &profile(&child), body).await, field);
    }
    patch(&state, &profile(UNKNOWN_ID), json!({ "display_name": "x" }))
        .await
        .expect_error(StatusCode::NOT_FOUND, "not_found");

    // A PIN is for adults, and is 4 to 8 digits.
    let pin = |profile_id: &str| format!("/api/profiles/{profile_id}/pin");
    let verify = |profile_id: &str| format!("/api/profiles/{profile_id}/verify-pin");
    put(&state, &pin(&child), json!({ "pin": "1234" }))
        .await
        .expect_error(StatusCode::CONFLICT, "adult_required");
    for bad in ["123", "123456789", "abcd", ""] {
        invalid(
            &put(&state, &pin(&adult), json!({ "pin": bad })).await,
            "pin",
        );
    }
    post(&state, &verify(&adult), json!({ "pin": "1234" }))
        .await
        .expect_error(StatusCode::CONFLICT, "pin_not_set");

    let with_pin = put(&state, &pin(&adult), json!({ "pin": "1234" })).await;
    let body = with_pin.expect(StatusCode::OK);
    assert_eq!(body["has_pin"], true);
    // Neither the PIN nor its hash is ever sent back, and the PIN is not stored as such.
    let everything = String::from_utf8(get(&state, "/api/profiles").await.body).unwrap();
    assert!(!everything.contains("pin_hash") && !everything.contains("argon2"));
    assert!(!String::from_utf8_lossy(&with_pin.body).contains("1234"));
    let stored: String = sqlx::query_scalar("SELECT pin_hash FROM profile WHERE id = ?1")
        .bind(&adult)
        .fetch_one(&state.db)
        .await
        .unwrap();
    assert!(stored.starts_with("argon2id-v1$") && !stored.contains("1234"));

    let verdict = |attempt: &'static str| {
        let (state, uri) = (state.clone(), verify(&adult));
        async move {
            post(&state, &uri, json!({ "pin": attempt }))
                .await
                .expect(StatusCode::OK)
        }
    };
    assert_eq!(verdict("1234").await, json!({ "valid": true }));
    assert_eq!(verdict("4321").await, json!({ "valid": false }));

    // Changing or removing the PIN needs the PIN in force.
    put(&state, &pin(&adult), json!({ "pin": "5678" }))
        .await
        .expect_error(StatusCode::FORBIDDEN, "pin_required");
    put(
        &state,
        &pin(&adult),
        json!({ "pin": "5678", "current_pin": "0000" }),
    )
    .await
    .expect_error(StatusCode::FORBIDDEN, "pin_incorrect");
    put(&state, &pin(&adult), json!({ "pin": null }))
        .await
        .expect_error(StatusCode::FORBIDDEN, "pin_required");
    put(
        &state,
        &pin(&adult),
        json!({ "pin": "5678", "current_pin": "1234" }),
    )
    .await
    .expect(StatusCode::OK);
    assert_eq!(verdict("1234").await, json!({ "valid": false }));
    assert_eq!(verdict("5678").await, json!({ "valid": true }));

    // The PIN survives a restart.
    state.close().await;
    let state = open(&dir).await;
    let reply = post(&state, &verify(&adult), json!({ "pin": "5678" })).await;
    assert_eq!(reply.expect(StatusCode::OK), json!({ "valid": true }));

    // One adult must remain; a profile that stops being an adult loses its PIN.
    patch(&state, &profile(&adult), json!({ "kind": "child" }))
        .await
        .expect_error(StatusCode::CONFLICT, "last_adult");
    let promoted = patch(&state, &profile(&child), json!({ "kind": "adult" }))
        .await
        .expect(StatusCode::OK);
    assert_eq!(promoted["kind"], "adult");
    let demoted = patch(&state, &profile(&adult), json!({ "kind": "child" }))
        .await
        .expect(StatusCode::OK);
    assert_eq!(demoted["has_pin"], false);
    post(&state, &verify(&adult), json!({ "pin": "5678" }))
        .await
        .expect_error(StatusCode::CONFLICT, "pin_not_set");

    let removed = put(&state, &pin(&child), json!({ "pin": "1111" }))
        .await
        .expect(StatusCode::OK);
    assert_eq!(removed["has_pin"], true);
    let removed = put(
        &state,
        &pin(&child),
        json!({ "pin": null, "current_pin": "1111" }),
    )
    .await
    .expect(StatusCode::OK);
    assert_eq!(removed["has_pin"], false);
}

#[tokio::test]
async fn sorting_by_creation_date_keeps_unknown_dates_apart_and_pages_correctly() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    // Import order is deliberately not date order.
    let dates = [
        ("year 2023", Some(("2023", "year"))),
        ("unknown, imported first", None),
        ("day in July 2024", Some(("2024-07-15", "day"))),
        ("July 2024", Some(("2024-07", "month"))),
        ("year 2024", Some(("2024", "year"))),
        ("unknown, imported last", None),
        ("another July 2024", Some(("2024-07", "month"))),
        ("first of July 2024", Some(("2024-07-01", "day"))),
    ];
    let mut ids = Vec::new();
    for (index, (title, date)) in dates.iter().enumerate() {
        let artwork = id(&upload(&state, &png(10 + index as u32, 10)).await);
        let mut body = json!({ "title": title });
        if let Some((value, precision)) = date {
            body["created_date"] = json!({ "value": value, "precision": precision });
        }
        patch(&state, &format!("/api/artworks/{artwork}"), body)
            .await
            .expect(StatusCode::OK);
        ids.push(artwork);
    }

    // Latest first by the earliest day each date allows; equal days by newest import;
    // unknown dates after all dated works, never somewhere in between.
    let expected_titles = [
        "day in July 2024",
        "first of July 2024",
        "another July 2024",
        "July 2024",
        "year 2024",
        "year 2023",
        "unknown, imported last",
        "unknown, imported first",
    ];
    let all = get(&state, "/api/artworks?sort=created")
        .await
        .expect(StatusCode::OK);
    let titles: Vec<&str> = all["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["title"].as_str().unwrap())
        .collect();
    assert_eq!(titles, expected_titles);
    assert_eq!(all["next_cursor"], Value::Null);
    let expected_ids: Vec<String> = all["items"].as_array().unwrap().iter().map(id).collect();

    // Every page size walks the same order without gaps or repeats, across the boundary
    // between dated and undated works and inside runs of equal dates.
    for limit in 1..=8 {
        let mut seen = Vec::new();
        let mut cursor: Option<String> = None;
        loop {
            let mut uri = format!("/api/artworks?sort=created&limit={limit}");
            if let Some(cursor) = &cursor {
                uri.push_str(&format!("&cursor={cursor}"));
            }
            let page = get(&state, &uri).await.expect(StatusCode::OK);
            let items = page["items"].as_array().unwrap();
            assert!(!items.is_empty() && items.len() <= limit);
            seen.extend(items.iter().map(id));
            match page["next_cursor"].as_str() {
                Some(next) => cursor = Some(next.to_owned()),
                None => break,
            }
        }
        assert_eq!(seen, expected_ids, "limit {limit}");
    }

    // The default stays import order, and each sort has its own cursors.
    let imported = listed(&state, "/api/artworks", None).await;
    assert_eq!(imported, ids.iter().rev().cloned().collect::<Vec<_>>());
    assert_eq!(
        listed(&state, "/api/artworks?sort=imported", None).await,
        imported
    );
    invalid(
        &get(
            &state,
            &format!("/api/artworks?sort=created&cursor={}", ids[0]),
        )
        .await,
        "cursor",
    );
    invalid(
        &get(&state, &format!("/api/artworks?cursor=unknown_{}", ids[0])).await,
        "cursor",
    );
    invalid(&get(&state, "/api/artworks?sort=newest").await, "query");

    // Sorting combines with the filters.
    put(
        &state,
        &format!("/api/artworks/{}/tags", ids[0]),
        json!({ "labels": ["pick"] }),
    )
    .await;
    put(
        &state,
        &format!("/api/artworks/{}/tags", ids[1]),
        json!({ "labels": ["pick"] }),
    )
    .await;
    put(
        &state,
        &format!("/api/artworks/{}/tags", ids[2]),
        json!({ "labels": ["pick"] }),
    )
    .await;
    assert_eq!(
        listed(&state, "/api/artworks?sort=created&tag=pick", None).await,
        [ids[2].clone(), ids[0].clone(), ids[1].clone()]
    );
}
