//! Integration tests for non-destructive tone curves (correction API + export/restore
//! round-trip) and the opt-in Google Photos Picker API (RBAC + mock OAuth/import flow).

mod common;

use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use axum::{
    Json, Router,
    body::Body,
    extract::{Query, State},
    http::{Method, Request, StatusCode, header},
    routing::{get as route_get, post},
};
use common::*;
use drawtrail_server::{
    AppState,
    access::WriteAccess,
    cli::{self, Command},
    config::GooglePhotosConfig,
    google_photos::{GooglePhotosService, PickerState},
    hosts::AllowedHosts,
    restore::restore,
};
use serde::Deserialize;
use serde_json::json;
use tempfile::TempDir;
use tokio::net::TcpListener;

#[tokio::test]
async fn tone_curves_preview_and_export_restore_round_trip() {
    let root = TempDir::new().unwrap();
    let library = root.path().join("library");
    let state = AppState::open(&library).await.unwrap();
    let source = png(40, 30);
    let source_hash = sha256_hex(&source);

    let created = upload(&state, &source).await;
    let artwork_id = created["id"].as_str().unwrap().to_owned();
    let page_id = created["pages"][0]["id"].as_str().unwrap().to_owned();

    // Save a full-frame recipe with tone curves only.
    let res = call(
        &state,
        Method::PUT,
        &format!("/api/pages/{page_id}/correction"),
        None,
        Some(json!({
            "corners": [[0.0, 0.0], [40.0, 0.0], [40.0, 30.0], [0.0, 30.0]],
            "quarter_turns": 0,
            "curves": {
                "rgb": [[0.0, 0.0], [0.25, 0.15], [0.5, 0.5], [0.75, 0.85], [1.0, 1.0]],
                "red": [[0.0, 0.0], [1.0, 0.8]]
            }
        })),
    )
    .await;
    let updated = res.expect(StatusCode::OK);
    let saved_curves = updated["pages"][0]["correction"]["curves"].clone();
    assert_eq!(saved_curves["red"], json!([[0.0, 0.0], [1.0, 0.8]]));

    // Preview derivative is served with JPEG bytes.
    let preview_url = updated["pages"][0]["preview_url"].as_str().unwrap();
    let preview = get(&state, preview_url).await;
    assert_eq!(preview.status, StatusCode::OK);
    assert!(preview.body.len() > 100);

    // Export and restore into a fresh library: curves recipe and original bytes survive identically.
    let original_bytes = get(&state, &format!("/api/media/{source_hash}/original"))
        .await
        .body;
    assert_eq!(original_bytes, source);
    state.close().await;

    let archive = root.path().join("backup.zip");
    let (_, ok) = cli::run(
        Command::Export {
            out: archive.clone(),
        },
        &library,
    )
    .await;
    assert!(ok);

    let restored_dir = root.path().join("restored");
    let report = restore(&archive, &restored_dir).await;
    assert!(report.ok, "{:?}", report.problems);

    let restored_state = AppState::open(&restored_dir).await.unwrap();
    let restored_work = get(&restored_state, &format!("/api/artworks/{artwork_id}"))
        .await
        .json();
    assert_eq!(
        restored_work["pages"][0]["correction"]["curves"],
        saved_curves
    );
    let restored_original = get(
        &restored_state,
        &format!("/api/media/{source_hash}/original"),
    )
    .await
    .body;
    assert_eq!(restored_original, source);
    restored_state.close().await;
}

#[tokio::test]
async fn google_photos_routes_refuse_non_writers() {
    let dir = TempDir::new().unwrap();
    let mut state = open(&dir).await;
    state.allowed_hosts = AllowedHosts::parse("drawtrail.example.dev");
    state.write_access = WriteAccess::from_all_lists(
        "writer@example.com",
        "writer-tok",
        "upload-tok",
        "replica-tok",
    );
    state.google_photos = Some(Arc::new(
        GooglePhotosService::new(GooglePhotosConfig {
            client_id: "cid".to_owned(),
            client_secret: "csecret".to_owned(),
            redirect_uri: Some(
                "https://drawtrail.example.dev/api/google-photos/callback".to_owned(),
            ),
        })
        .unwrap(),
    ));

    // Read-only visitor is refused on status, callback, and session endpoints.
    for path in [
        "/api/google-photos/status",
        "/api/google-photos/callback?state=x&code=y",
        "/api/google-photos/sessions/s1",
    ] {
        let req = Request::builder()
            .method(Method::GET)
            .uri(path)
            .header(header::HOST, "drawtrail.example.dev")
            .header("cf-access-authenticated-user-email", "guest@example.com")
            .body(Body::empty())
            .unwrap();
        let res = send(&state, req).await;
        res.expect_error(StatusCode::FORBIDDEN, "read_only_access");
    }

    // Uploader and replica service tokens are refused too.
    for token in ["upload-tok", "replica-tok"] {
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/google-photos/status")
            .header(header::HOST, "drawtrail.example.dev")
            .header("cf-access-client-id", token)
            .body(Body::empty())
            .unwrap();
        let res = send(&state, req).await;
        res.expect_error(StatusCode::FORBIDDEN, "read_only_access");
    }

    // Writer sees google_photos_enabled: true in /api/library.
    let req = Request::builder()
        .method(Method::GET)
        .uri("/api/library")
        .header(header::HOST, "drawtrail.example.dev")
        .header("cf-access-authenticated-user-email", "writer@example.com")
        .body(Body::empty())
        .unwrap();
    let lib = send(&state, req).await;
    assert_eq!(lib.expect(StatusCode::OK)["google_photos_enabled"], true);
}

#[derive(Clone)]
struct MockGoogleState {
    base_url: String,
    image_bytes: Arc<Vec<u8>>,
    deleted: Arc<AtomicBool>,
}

#[tokio::test]
async fn google_photos_mock_oauth_picker_and_duplicate_skip_import() {
    let sample_png = Arc::new(png(32, 24));
    let expected_hash = sha256_hex(&sample_png);
    let deleted = Arc::new(AtomicBool::new(false));

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let base_url = format!("http://{addr}");
    let mock_state = MockGoogleState {
        base_url: base_url.clone(),
        image_bytes: Arc::clone(&sample_png),
        deleted: Arc::clone(&deleted),
    };

    #[derive(Deserialize)]
    struct MediaQuery {
        #[serde(rename = "sessionId")]
        _session_id: String,
    }

    let mock_app = Router::new()
        .route(
            "/token",
            post(|| async {
                Json(json!({
                    "access_token": "tok-abc",
                    "refresh_token": "ref-xyz",
                    "expires_in": 3600
                }))
            }),
        )
        .route(
            "/v1/sessions",
            post(|| async {
                Json(json!({
                    "id": "mock-sess-1",
                    "pickerUri": "https://photospicker.google.com/mock-sess-1",
                    "pollingConfig": { "pollInterval": "2s" }
                }))
            }),
        )
        .route(
            "/v1/sessions/{id}",
            route_get(|| async { Json(json!({ "mediaItemsSet": true })) }).delete(
                |State(st): State<MockGoogleState>| async move {
                    st.deleted.store(true, Ordering::SeqCst);
                    StatusCode::OK
                },
            ),
        )
        .route(
            "/v1/mediaItems",
            route_get(
                |State(st): State<MockGoogleState>, Query(_q): Query<MediaQuery>| async move {
                    Json(json!({
                        "mediaItems": [
                            {
                                "type": "PHOTO",
                                "mediaFile": {
                                    "baseUrl": format!("{}/download/photo1", st.base_url),
                                    "filename": "sketch.png"
                                }
                            },
                            {
                                "type": "VIDEO",
                                "mediaFile": {
                                    "baseUrl": format!("{}/download/video1", st.base_url),
                                    "filename": "clip.mp4"
                                }
                            }
                        ]
                    }))
                },
            ),
        )
        .route(
            "/download/photo1=d",
            route_get(|State(st): State<MockGoogleState>| async move {
                (
                    [(header::CONTENT_TYPE, "image/png")],
                    (*st.image_bytes).clone(),
                )
            }),
        )
        .with_state(mock_state);

    let server_task = tokio::spawn(async move {
        let _ = axum::serve(listener, mock_app).await;
    });

    let dir = TempDir::new().unwrap();
    let mut state = open(&dir).await;
    let service = Arc::new(
        GooglePhotosService::with_mock_endpoints(
            GooglePhotosConfig {
                client_id: "cid".to_owned(),
                client_secret: "csecret".to_owned(),
                redirect_uri: Some("http://127.0.0.1:4780/api/google-photos/callback".to_owned()),
            },
            format!("{base_url}/auth"),
            format!("{base_url}/token"),
            base_url.clone(),
        )
        .unwrap(),
    );
    state.google_photos = Some(Arc::clone(&service));

    // OAuth start -> callback completes and connects.
    let auth_url = service
        .start_auth("http://127.0.0.1:4780/api/google-photos/callback".to_owned())
        .await;
    let oauth_state = auth_url
        .split("state=")
        .nth(1)
        .unwrap()
        .split('&')
        .next()
        .unwrap();
    service
        .complete_auth(oauth_state, "code-123")
        .await
        .unwrap();
    assert!(service.is_connected().await);

    let artist_id = default_profile(&state).await;

    // First import creates 1 artwork and skips the video.
    let created = service
        .create_session(artist_id.clone(), artist_id.clone())
        .await
        .unwrap();
    let mut final_status = None;
    for _ in 0..40 {
        let status = service
            .session_status(&state, &created.session_id)
            .await
            .unwrap();
        if status.state == PickerState::Done {
            final_status = Some(status);
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    let done = final_status.expect("first import finishes");
    assert_eq!(
        (
            done.total,
            done.added,
            done.existed,
            done.skipped,
            done.failed
        ),
        (2, 1, 0, 1, 0)
    );
    assert!(deleted.load(Ordering::SeqCst));

    // Stored original bytes match the downloaded PNG byte-for-byte.
    let stored = get(&state, &format!("/api/media/{expected_hash}/original"))
        .await
        .body;
    assert_eq!(stored, *sample_png);

    // Re-running with the same bytes counts existed: 1 (on_duplicate=skip).
    let created2 = service
        .create_session(artist_id.clone(), artist_id)
        .await
        .unwrap();
    let mut second_status = None;
    for _ in 0..40 {
        let status = service
            .session_status(&state, &created2.session_id)
            .await
            .unwrap();
        if status.state == PickerState::Done {
            second_status = Some(status);
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    let done2 = second_status.expect("second import finishes");
    assert_eq!(
        (done2.added, done2.existed, done2.skipped, done2.failed),
        (0, 1, 1, 0)
    );

    let wall = get(&state, "/api/artworks").await.json();
    assert_eq!(wall["items"].as_array().unwrap().len(), 1);

    server_task.abort();
    state.close().await;
}
