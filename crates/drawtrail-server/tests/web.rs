//! The server serves the built web app next to the API (M0-9). The "build" here is a few
//! generated files in a temporary directory.

use axum::{
    body::Body,
    http::{Method, Request, StatusCode, header},
};
use drawtrail_server::{AppState, app, web::with_web_app};
use http_body_util::BodyExt;
use tempfile::TempDir;
use tower::ServiceExt;

const INDEX: &str = "<!doctype html><title>DrawTrail test build</title>";
const SCRIPT: &str = "console.log('app')";

struct Reply {
    status: StatusCode,
    cache: String,
    content_type: String,
    body: String,
}

async fn request(router: &axum::Router, method: Method, uri: &str) -> Reply {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .body(Body::empty())
        .unwrap();
    let response = router.clone().oneshot(request).await.unwrap();
    let header = |name| {
        response
            .headers()
            .get(name)
            .map(|value: &header::HeaderValue| value.to_str().unwrap().to_owned())
            .unwrap_or_default()
    };
    Reply {
        status: response.status(),
        cache: header(header::CACHE_CONTROL),
        content_type: header(header::CONTENT_TYPE),
        body: String::from_utf8(
            response
                .into_body()
                .collect()
                .await
                .unwrap()
                .to_bytes()
                .to_vec(),
        )
        .unwrap(),
    }
}

#[tokio::test]
async fn the_web_app_is_served_with_spa_fallback_next_to_the_api() {
    let library = TempDir::new().unwrap();
    let root = TempDir::new().unwrap();
    let web = root.path().join("web");
    std::fs::create_dir_all(web.join("assets")).unwrap();
    std::fs::write(web.join("index.html"), INDEX).unwrap();
    std::fs::write(web.join("favicon.svg"), "<svg/>").unwrap();
    std::fs::write(web.join("assets").join("index-3fa9c1d2.js"), SCRIPT).unwrap();
    // Something next to the web directory that must never be reachable.
    std::fs::write(root.path().join("drawtrail-outside.txt"), "secret").unwrap();

    let state = AppState::open(library.path()).await.unwrap();
    let router = with_web_app(app(state.clone()), &web);
    let get = |uri: &'static str| request(&router, Method::GET, uri);

    // The app itself and every route of the app: index.html, always revalidated.
    for uri in [
        "/",
        "/index.html",
        "/studio",
        "/artworks/0190a000/edit",
        "/trash?x=1",
    ] {
        let reply = get(uri).await;
        assert_eq!(reply.status, StatusCode::OK, "{uri}");
        assert_eq!(reply.body, INDEX, "{uri}");
        assert_eq!(reply.content_type, "text/html", "{uri}");
        assert_eq!(reply.cache, "no-cache", "{uri}");
    }

    // Hashed assets never change and are cached for good; a missing one is a real 404.
    let script = get("/assets/index-3fa9c1d2.js").await;
    assert_eq!(script.status, StatusCode::OK);
    assert_eq!(script.body, SCRIPT);
    assert!(
        script.content_type.contains("javascript"),
        "{}",
        script.content_type
    );
    assert_eq!(script.cache, "public, max-age=31536000, immutable");
    let missing = get("/assets/index-00000000.js").await;
    assert_eq!(missing.status, StatusCode::NOT_FOUND);
    assert_eq!(missing.cache, "no-cache");

    // Other files of the build are served as they are, without the long cache.
    let icon = get("/favicon.svg").await;
    assert_eq!(
        (icon.status, icon.body.as_str()),
        (StatusCode::OK, "<svg/>")
    );
    assert_eq!(icon.cache, "no-cache");

    // The API is unaffected: it answers, and unknown API paths stay JSON 404s.
    let health = get("/api/health").await;
    assert_eq!(health.status, StatusCode::OK);
    assert!(health.body.contains("\"ok\""));
    for uri in ["/api/nope", "/api/artworks/x/y/z", "/api", "/api/"] {
        let reply = get(uri).await;
        assert_eq!(reply.status, StatusCode::NOT_FOUND, "{uri}");
        assert_eq!(reply.body, r#"{"code":"not_found"}"#, "{uri}");
        assert_eq!(reply.content_type, "application/json", "{uri}");
    }

    // Nothing outside the web directory is reachable, and the app is read-only.
    for uri in [
        "/../drawtrail-outside.txt",
        "/%2e%2e/drawtrail-outside.txt",
        "/assets/../../drawtrail-outside.txt",
        "/assets/%2e%2e/%2e%2e/drawtrail-outside.txt",
    ] {
        let reply = get(uri).await;
        assert!(!reply.body.contains("secret"), "{uri}");
    }
    let post = request(&router, Method::POST, "/studio").await;
    assert_eq!(post.status, StatusCode::METHOD_NOT_ALLOWED);

    // Without a web directory the server is the API only.
    let api_only = app(state);
    assert_eq!(
        request(&api_only, Method::GET, "/").await.status,
        StatusCode::NOT_FOUND
    );
}
