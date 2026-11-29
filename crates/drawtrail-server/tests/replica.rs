//! The read-only replica (ADR 0012, R-1 and R-2): a primary served on a local port, and a
//! replica in a second temporary library that pulls from it over HTTP.

mod common;

use std::{
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

use axum::{
    Router,
    body::Body,
    extract::Request,
    http::{Method, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    routing::get as route_get,
};
use common::*;
use drawtrail_server::{
    AppState, app,
    config::{ReplicaConfig, Role},
    db,
    sync::STATE_FILE,
};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::{net::TcpListener, task::JoinHandle};

/// A router served on a port of its own, as a replica would reach a primary.
struct Served {
    url: String,
    task: JoinHandle<()>,
}

impl Served {
    async fn stop(self) {
        self.task.abort();
        let _ = self.task.await;
    }
}

async fn serve(router: Router) -> Served {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let task = tokio::spawn(async move {
        axum::serve(listener, router).await.unwrap();
    });
    Served { url, task }
}

/// The primary's API, counting how many originals are downloaded from it.
fn counting(primary: &AppState, downloads: Arc<AtomicUsize>) -> Router {
    app(primary.clone()).layer(axum::middleware::from_fn(
        move |request: Request, next: Next| {
            let downloads = downloads.clone();
            async move {
                if request.uri().path().ends_with("/original") {
                    downloads.fetch_add(1, Ordering::SeqCst);
                }
                next.run(request).await
            }
        },
    ))
}

async fn open_replica(dir: &Path, primary_url: &str) -> AppState {
    let role = Role::Replica(ReplicaConfig {
        primary_url: primary_url.to_owned(),
        // The tests pull on demand.
        interval: Duration::from_secs(3600),
    });
    AppState::open_as(dir, &role).await.unwrap()
}

/// Pulls and waits for the outcome.
async fn pull(replica: &AppState) -> Value {
    call(
        replica,
        Method::POST,
        "/api/sync/pull?wait=true",
        None,
        None,
    )
    .await
    .expect(StatusCode::OK)
}

fn staging_is_empty(dir: &Path) -> bool {
    std::fs::read_dir(dir.join("staging")).unwrap().count() == 0
}

#[tokio::test]
async fn an_empty_replica_becomes_an_equal_copy_and_then_follows_the_primary() {
    let (primary_dir, replica_dir) = (TempDir::new().unwrap(), TempDir::new().unwrap());
    let primary = open(&primary_dir).await;
    populate(&primary).await;
    let downloads = Arc::new(AtomicUsize::new(0));
    let served = serve(counting(&primary, downloads.clone())).await;

    let replica = open_replica(replica_dir.path(), &served.url).await;
    let before = get(&replica, "/api/library").await.expect(StatusCode::OK);
    assert_eq!(before["role"], "replica");
    assert_eq!(before["replica"]["primary_url"], served.url.as_str());
    assert_eq!(before["replica"]["last_sync_status"], "never");
    assert_eq!(before["replica"]["last_sync_at"], Value::Null);
    assert_ne!(
        before["id"],
        get(&primary, "/api/library").await.json()["id"]
    );

    // First pull: everything.
    let status = pull(&replica).await;
    assert_eq!(status["last_sync_status"], "ok", "{status}");
    assert_eq!(status["last_error"], Value::Null);
    assert_eq!(status["in_progress"], false);
    assert!(status["last_sync_at"].is_string());
    let files = originals(primary_dir.path());
    assert_eq!(status["originals_expected"], files.len());
    assert_eq!(status["originals_present"], files.len());
    assert_eq!(downloads.load(Ordering::SeqCst), files.len());

    // Rows (the library's identity and PIN hashes included) and bytes are the primary's.
    assert_eq!(
        table_rows(replica_dir.path()).await,
        table_rows(primary_dir.path()).await
    );
    assert_eq!(originals(replica_dir.path()), files);
    assert!(staging_is_empty(replica_dir.path()));

    // The API of the copy shows the same library, and says what it is.
    let library = get(&replica, "/api/library").await.expect(StatusCode::OK);
    assert_eq!(
        library["id"],
        get(&primary, "/api/library").await.json()["id"]
    );
    assert_eq!(library["role"], "replica");
    assert_eq!(library["replica"]["last_sync_status"], "ok");
    assert_eq!(
        get(&replica, "/api/sync/status")
            .await
            .expect(StatusCode::OK),
        library["replica"]
    );
    assert_eq!(
        get(&replica, "/api/artworks").await.json()["items"],
        get(&primary, "/api/artworks").await.json()["items"]
    );
    // Derivatives are not transferred; the replica makes its own.
    let wall = get(&replica, "/api/artworks").await.json();
    let thumb = wall["items"][0]["cover"]["thumbnail_url"].as_str().unwrap();
    assert_eq!(get(&replica, thumb).await.status, StatusCode::OK);

    // New work on the primary: two uploads, an edit, a work deleted for good.
    let added = upload(&primary, &png(70, 50)).await;
    upload(&primary, &png(71, 51)).await;
    call(
        &primary,
        Method::PATCH,
        &format!("/api/artworks/{}", id(&added)),
        None,
        Some(json!({ "title": "Generated later" })),
    )
    .await
    .expect(StatusCode::OK);
    call(
        &primary,
        Method::POST,
        "/api/trash/empty",
        None,
        Some(json!({ "pin": "2468" })),
    )
    .await
    .expect(StatusCode::OK);
    primary.derivatives.idle().await;
    assert_ne!(
        table_rows(replica_dir.path()).await,
        table_rows(primary_dir.path()).await
    );

    // Second pull: only the two new files travel.
    downloads.store(0, Ordering::SeqCst);
    let status = pull(&replica).await;
    assert_eq!(status["last_sync_status"], "ok", "{status}");
    assert_eq!(downloads.load(Ordering::SeqCst), 2);
    assert_eq!(
        table_rows(replica_dir.path()).await,
        table_rows(primary_dir.path()).await
    );
    let copied = originals(replica_dir.path());
    for (hash, bytes) in originals(primary_dir.path()) {
        assert_eq!(copied.get(&hash), Some(&bytes), "{hash}");
    }
    let wall = get(&replica, "/api/artworks").await.json();
    assert_eq!(wall["items"].as_array().unwrap().len(), 4);

    // A third pull with nothing new downloads nothing and changes nothing.
    downloads.store(0, Ordering::SeqCst);
    let status = pull(&replica).await;
    assert_eq!(status["last_sync_status"], "ok");
    assert_eq!(downloads.load(Ordering::SeqCst), 0);

    // The state of the copy survives a restart of the replica.
    replica.close().await;
    assert!(replica_dir.path().join(STATE_FILE).is_file());
    let replica = open_replica(replica_dir.path(), &served.url).await;
    let library = get(&replica, "/api/library").await.expect(StatusCode::OK);
    assert_eq!(library["replica"]["last_sync_status"], "ok");
    assert_eq!(library["replica"]["last_sync_at"], status["last_sync_at"]);
    assert_eq!(
        table_rows(replica_dir.path()).await,
        table_rows(primary_dir.path()).await
    );

    // Started as a primary, the copy is simply the library (ADR 0012: nothing to convert).
    replica.close().await;
    let promoted = open(&replica_dir).await;
    let library = get(&promoted, "/api/library").await.expect(StatusCode::OK);
    assert_eq!(library["role"], "primary");
    assert_eq!(library["replica"], Value::Null);
    upload(&promoted, &png(33, 44)).await;
    served.stop().await;
}

#[tokio::test]
async fn a_replica_refuses_every_write() {
    let (primary_dir, replica_dir) = (TempDir::new().unwrap(), TempDir::new().unwrap());
    let primary = open(&primary_dir).await;
    populate(&primary).await;
    let served = serve(app(primary.clone())).await;
    let replica = open_replica(replica_dir.path(), &served.url).await;
    assert_eq!(pull(&replica).await["last_sync_status"], "ok");
    let rows = table_rows(replica_dir.path()).await;

    let wall = get(&replica, "/api/artworks").await.json();
    let artwork = id(&wall["items"][0]);
    let adult = default_profile(&replica).await;
    let writes = [
        (Method::POST, "/api/profiles".to_owned()),
        (Method::PATCH, format!("/api/profiles/{adult}")),
        (Method::PUT, format!("/api/profiles/{adult}/pin")),
        (Method::PATCH, format!("/api/artworks/{artwork}")),
        (Method::DELETE, format!("/api/artworks/{artwork}")),
        (Method::POST, format!("/api/artworks/{artwork}/restore")),
        (Method::PUT, format!("/api/artworks/{artwork}/favorite")),
        (Method::DELETE, format!("/api/artworks/{artwork}/favorite")),
        (Method::PUT, format!("/api/artworks/{artwork}/tags")),
        (Method::POST, "/api/tags/bulk".to_owned()),
        (Method::PATCH, format!("/api/tags/{artwork}")),
        (Method::DELETE, format!("/api/tags/{artwork}")),
        (Method::POST, format!("/api/tags/{artwork}/merge")),
        (Method::PUT, format!("/api/artworks/{artwork}/story")),
        (Method::POST, format!("/api/artworks/{artwork}/comments")),
        (Method::POST, "/api/trash/empty".to_owned()),
        (Method::POST, "/api/anything/added/later".to_owned()),
    ];
    for (method, uri) in writes {
        let reply = call(&replica, method.clone(), &uri, None, Some(json!({}))).await;
        assert_eq!(reply.status, StatusCode::CONFLICT, "{method} {uri}");
        assert_eq!(reply.json(), json!({ "code": "read_only_replica" }));
    }
    // An upload is refused before a byte of it is stored.
    let artist = default_profile(&replica).await;
    upload_as(&replica, &artist, "new.png", &png(40, 40))
        .await
        .expect_error(StatusCode::CONFLICT, "read_only_replica");
    post_file(
        &replica,
        &format!("/api/artworks/{artwork}/pages"),
        &[],
        "p.png",
        &png(41, 41),
    )
    .await
    .expect_error(StatusCode::CONFLICT, "read_only_replica");
    assert!(staging_is_empty(replica_dir.path()));
    assert_eq!(table_rows(replica_dir.path()).await, rows);
    assert_eq!(originals(replica_dir.path()), originals(primary_dir.path()));

    // Reading works, and so does checking a PIN, which changes nothing.
    get(&replica, &format!("/api/artworks/{artwork}"))
        .await
        .expect(StatusCode::OK);
    let verdict = call(
        &replica,
        Method::POST,
        &format!("/api/profiles/{adult}/verify-pin"),
        None,
        Some(json!({ "pin": "2468" })),
    )
    .await
    .expect(StatusCode::OK);
    assert_eq!(verdict["valid"], true);
    // An adult can take an export from the copy with the primary switched off.
    let export = get(&replica, &format!("/api/export?profile={adult}")).await;
    assert_eq!(export.status, StatusCode::OK);

    // Without `wait` a pull is started and reported as running.
    let started = call(&replica, Method::POST, "/api/sync/pull", None, None).await;
    assert_eq!(started.status, StatusCode::ACCEPTED);
    assert_eq!(started.json()["in_progress"], true);
    assert_eq!(pull(&replica).await["last_sync_status"], "ok");

    // A primary is not a replica.
    get(&primary, "/api/sync/status")
        .await
        .expect_error(StatusCode::CONFLICT, "not_a_replica");
    call(&primary, Method::POST, "/api/sync/pull", None, None)
        .await
        .expect_error(StatusCode::CONFLICT, "not_a_replica");
    let library = get(&primary, "/api/library").await.expect(StatusCode::OK);
    assert_eq!(library["role"], "primary");
    assert_eq!(library["replica"], Value::Null);
    served.stop().await;
}

#[tokio::test]
async fn a_pull_against_a_dead_primary_leaves_the_old_copy_usable() {
    let (primary_dir, replica_dir) = (TempDir::new().unwrap(), TempDir::new().unwrap());
    let primary = open(&primary_dir).await;
    populate(&primary).await;
    let served = serve(app(primary.clone())).await;
    let url = served.url.clone();
    let replica = open_replica(replica_dir.path(), &url).await;
    let synced = pull(&replica).await;
    assert_eq!(synced["last_sync_status"], "ok");
    let rows = table_rows(replica_dir.path()).await;
    let files = originals(replica_dir.path());

    // The Mac mini is switched off.
    upload(&primary, &png(60, 60)).await;
    served.stop().await;
    let status = pull(&replica).await;
    assert_eq!(status["last_sync_status"], "failed");
    assert_eq!(status["last_error"], "primary_unreachable");
    assert_eq!(status["in_progress"], false);
    // When the copy was last good is still known.
    assert_eq!(status["last_sync_at"], synced["last_sync_at"]);
    assert_ne!(status["last_attempt_at"], synced["last_attempt_at"]);

    assert_eq!(table_rows(replica_dir.path()).await, rows);
    assert_eq!(originals(replica_dir.path()), files);
    assert!(staging_is_empty(replica_dir.path()));
    let wall = get(&replica, "/api/artworks").await.expect(StatusCode::OK);
    assert_eq!(wall["items"].as_array().unwrap().len(), 2);
    let cover = wall["items"][0]["cover"]["sha256"].as_str().unwrap();
    let original = get(&replica, &format!("/api/media/{cover}/original")).await;
    assert_eq!(original.body, files[cover]);
    let library = get(&replica, "/api/library").await.expect(StatusCode::OK);
    assert_eq!(library["replica"]["last_sync_status"], "failed");
    assert_eq!(library["replica"]["last_error"], "primary_unreachable");
}

/// The primary's API with one route replaced.
fn sabotaged(primary: &AppState, path: &str, handler: axum::routing::MethodRouter) -> Router {
    Router::new()
        .route(path, handler)
        .fallback_service(app(primary.clone()))
}

#[tokio::test]
async fn an_interrupted_pull_keeps_what_it_fetched_and_the_next_one_resumes() {
    let (primary_dir, replica_dir) = (TempDir::new().unwrap(), TempDir::new().unwrap());
    let primary = open(&primary_dir).await;
    populate(&primary).await;
    let files = originals(primary_dir.path());

    // The originals arrive; then the snapshot turns out to be rubbish.
    let broken = serve(sabotaged(
        &primary,
        "/api/sync/snapshot",
        route_get(|| async { "this is not a database, however long it is".repeat(200) }),
    ))
    .await;
    let replica = open_replica(replica_dir.path(), &broken.url).await;
    let own_rows = table_rows(replica_dir.path()).await;
    let status = pull(&replica).await;
    assert_eq!(status["last_sync_status"], "failed");
    assert_eq!(status["last_error"], "snapshot_invalid");
    assert_eq!(status["last_sync_at"], Value::Null);
    assert_eq!(status["originals_present"], files.len());
    // The database is exactly what it was; the files already fetched are kept.
    assert_eq!(table_rows(replica_dir.path()).await, own_rows);
    assert_eq!(originals(replica_dir.path()), files);
    assert!(staging_is_empty(replica_dir.path()));
    get(&replica, "/api/artworks").await.expect(StatusCode::OK);
    replica.close().await;
    broken.stop().await;

    // A snapshot cut off in the middle is no better.
    let cut = serve(sabotaged(
        &primary,
        "/api/sync/snapshot",
        route_get({
            let primary = primary.clone();
            move || {
                let primary = primary.clone();
                async move {
                    let whole = get(&primary, "/api/sync/snapshot").await.body;
                    whole[..whole.len() / 2].to_vec()
                }
            }
        }),
    ))
    .await;
    let replica = open_replica(replica_dir.path(), &cut.url).await;
    assert_eq!(pull(&replica).await["last_error"], "snapshot_invalid");
    assert_eq!(table_rows(replica_dir.path()).await, own_rows);
    replica.close().await;
    cut.stop().await;

    // Against the real primary nothing is downloaded twice.
    let downloads = Arc::new(AtomicUsize::new(0));
    let served = serve(counting(&primary, downloads.clone())).await;
    let replica = open_replica(replica_dir.path(), &served.url).await;
    assert_eq!(
        get(&replica, "/api/library").await.json()["replica"]["last_error"],
        "snapshot_invalid"
    );
    let status = pull(&replica).await;
    assert_eq!(status["last_sync_status"], "ok", "{status}");
    assert_eq!(downloads.load(Ordering::SeqCst), 0);
    assert_eq!(
        table_rows(replica_dir.path()).await,
        table_rows(primary_dir.path()).await
    );
    served.stop().await;
}

#[tokio::test]
async fn a_corrupted_original_download_is_rejected() {
    let (primary_dir, replica_dir) = (TempDir::new().unwrap(), TempDir::new().unwrap());
    let primary = open(&primary_dir).await;
    populate(&primary).await;

    // Every original arrives with one bit wrong, at its right length.
    let flipping = app(primary.clone()).layer(axum::middleware::from_fn(
        |request: Request, next: Next| async move {
            let original = request.uri().path().ends_with("/original");
            let response = next.run(request).await;
            if !original {
                return response;
            }
            let mut bytes = response
                .into_body()
                .collect()
                .await
                .unwrap()
                .to_bytes()
                .to_vec();
            let middle = bytes.len() / 2;
            bytes[middle] ^= 0x04;
            Response::new(Body::from(bytes))
        },
    ));
    let served = serve(flipping).await;
    let replica = open_replica(replica_dir.path(), &served.url).await;
    let own_rows = table_rows(replica_dir.path()).await;

    let status = pull(&replica).await;
    assert_eq!(status["last_sync_status"], "failed");
    assert_eq!(status["last_error"], "original_corrupt");
    // Nothing unverified entered the store, and the database was not touched.
    assert!(originals(replica_dir.path()).is_empty());
    assert!(staging_is_empty(replica_dir.path()));
    assert_eq!(table_rows(replica_dir.path()).await, own_rows);
    served.stop().await;

    // The same for a file that arrives short or long.
    for body in [Vec::new(), vec![0u8; 1_000_000]] {
        let wrong_size = serve(
            Router::new()
                .route(
                    "/api/media/{sha256}/original",
                    route_get(move || {
                        let body = body.clone();
                        async move { body.into_response() }
                    }),
                )
                .fallback_service(app(primary.clone())),
        )
        .await;
        let replica = open_replica(replica_dir.path(), &wrong_size.url).await;
        assert_eq!(pull(&replica).await["last_error"], "original_corrupt");
        assert!(originals(replica_dir.path()).is_empty());
        assert!(staging_is_empty(replica_dir.path()));
        replica.close().await;
        wrong_size.stop().await;
    }
}

#[tokio::test]
async fn a_replica_never_overwrites_a_different_library() {
    let (primary_dir, other_dir) = (TempDir::new().unwrap(), TempDir::new().unwrap());
    let primary = open(&primary_dir).await;
    populate(&primary).await;
    let served = serve(app(primary.clone())).await;

    // A library with work of its own, mistakenly configured as a replica of another.
    let other = open(&other_dir).await;
    upload(&other, &png(55, 66)).await;
    other.close().await;
    let rows = table_rows(other_dir.path()).await;

    let replica = open_replica(other_dir.path(), &served.url).await;
    let status = pull(&replica).await;
    assert_eq!(status["last_sync_status"], "failed");
    assert_eq!(status["last_error"], "library_mismatch");
    assert_eq!(table_rows(other_dir.path()).await, rows);
    assert_eq!(
        db::library_id(&replica.db).await.unwrap(),
        rows["library"][0]["id"].as_str().unwrap()
    );
    served.stop().await;
}

#[tokio::test]
async fn snapshots_are_consistent_while_the_primary_is_written_to() {
    let primary_dir = TempDir::new().unwrap();
    let primary = open(&primary_dir).await;
    populate(&primary).await;
    let scratch = TempDir::new().unwrap();

    let writer = {
        let primary = primary.clone();
        tokio::spawn(async move {
            for n in 0..40u32 {
                let artwork = upload(&primary, &png(20 + n, 30)).await;
                let uri = format!("/api/artworks/{}/tags", id(&artwork));
                let body = json!({ "labels": [format!("generated {n}")] });
                call(&primary, Method::PUT, &uri, None, Some(body))
                    .await
                    .expect(StatusCode::OK);
            }
        })
    };

    let mut sizes = Vec::new();
    let mut taken = 0;
    while !writer.is_finished() || taken < 3 {
        let reply = get(&primary, "/api/sync/snapshot").await;
        assert_eq!(reply.status, StatusCode::OK);
        let path = scratch.path().join(format!("snapshot-{taken}.sqlite"));
        std::fs::write(&path, &reply.body).unwrap();
        // Sound, with every reference intact, and every row's file already in the store:
        // bytes are committed before their row.
        let info = db::prepare_snapshot(&path).await.expect("a sound snapshot");
        for (sha256, _) in &info.originals {
            assert!(original_path(&primary_dir, sha256).is_file());
        }
        sizes.push(info.originals.len());
        taken += 1;
    }
    writer.await.unwrap();
    assert!(sizes.windows(2).all(|pair| pair[0] <= pair[1]), "{sizes:?}");
    primary.derivatives.idle().await;
    // Nothing of a snapshot stays behind on the primary.
    assert!(staging_is_empty(primary_dir.path()));

    // The listing pages through every original exactly once.
    let expected: Vec<String> = db::referenced_originals(&primary.db)
        .await
        .unwrap()
        .into_iter()
        .map(|(sha256, _)| sha256)
        .collect();
    let mut listed = Vec::new();
    let mut after = String::new();
    loop {
        let page = get(
            &primary,
            &format!("/api/sync/originals?limit=7&after={after}"),
        )
        .await
        .expect(StatusCode::OK);
        assert_eq!(page["total"], expected.len());
        for item in page["items"].as_array().unwrap() {
            let sha256 = item["sha256"].as_str().unwrap();
            let size = std::fs::metadata(original_path(&primary_dir, sha256))
                .unwrap()
                .len();
            assert_eq!(item["size_bytes"], size);
            listed.push(sha256.to_owned());
        }
        match page["next_after"].as_str() {
            Some(next) => after = next.to_owned(),
            None => break,
        }
    }
    assert_eq!(listed, expected);
    assert!(expected.len() > 40);
    for uri in [
        "/api/sync/originals?after=../../etc",
        "/api/sync/originals?limit=0",
        "/api/sync/originals?limit=5001",
    ] {
        get(&primary, uri)
            .await
            .expect_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
}
