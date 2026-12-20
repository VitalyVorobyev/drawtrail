//! The server serves the built web app next to the API (M0-9). The "build" here is a few
//! generated files in a temporary directory.

use axum::{
    body::Body,
    http::{Method, Request, StatusCode, header},
};
use drawtrail_server::{AppState, app, hosts::AllowedHosts, web::with_web_app};
use http_body_util::BodyExt;
use tempfile::TempDir;
use tower::ServiceExt;

const INDEX: &str = "<!doctype html><title>DrawTrail test build</title>";
const SCRIPT: &str = "console.log('app')";
const WORKER: &str = "self.addEventListener('fetch', () => {})";
const MANIFEST: &str = r#"{"name":"DrawTrail test build"}"#;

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
        .header(header::HOST, "127.0.0.1:4780")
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
    std::fs::write(web.join("sw.js"), WORKER).unwrap();
    std::fs::write(web.join("manifest.webmanifest"), MANIFEST).unwrap();
    std::fs::write(web.join("icon-192.png"), "png").unwrap();
    std::fs::write(web.join("apple-touch-icon.png"), "png").unwrap();
    std::fs::write(web.join("assets").join("index-3fa9c1d2.js"), SCRIPT).unwrap();
    // Something next to the web directory that must never be reachable.
    std::fs::write(root.path().join("drawtrail-outside.txt"), "secret").unwrap();

    let state = AppState::open(library.path()).await.unwrap();
    let router = with_web_app(state.clone(), &web);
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

    // What makes the app installable must never be served stale: the service worker, the
    // manifest and the page are asked for again every time. Only hashed assets are kept.
    let worker = get("/sw.js").await;
    assert_eq!(worker.status, StatusCode::OK);
    assert_eq!(worker.body, WORKER);
    assert!(
        worker.content_type.contains("javascript"),
        "{}",
        worker.content_type
    );
    assert_eq!(worker.cache, "no-cache");
    let manifest = get("/manifest.webmanifest").await;
    assert_eq!(manifest.status, StatusCode::OK);
    assert_eq!(manifest.body, MANIFEST);
    assert_eq!(manifest.content_type, "application/manifest+json");
    assert_eq!(manifest.cache, "no-cache");
    for uri in ["/icon-192.png", "/apple-touch-icon.png"] {
        let icon = get(uri).await;
        assert_eq!(icon.status, StatusCode::OK, "{uri}");
        assert_eq!(icon.content_type, "image/png", "{uri}");
        assert_eq!(icon.cache, "no-cache", "{uri}");
    }
    // The addresses the installed app opens at are the app's own routes.
    for uri in ["/?do=capture", "/?shared=2", "/?shared=failed"] {
        let reply = get(uri).await;
        assert_eq!(reply.status, StatusCode::OK, "{uri}");
        assert_eq!(reply.body, INDEX, "{uri}");
        assert_eq!(reply.cache, "no-cache", "{uri}");
    }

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
    for uri in ["/studio", "/sw.js", "/share-target/x"] {
        let post = request(&router, Method::POST, uri).await;
        assert_eq!(post.status, StatusCode::METHOD_NOT_ALLOWED, "{uri}");
    }

    // A name the server does not answer to gets neither the app nor the API (DNS rebinding);
    // a name added in `DRAWTRAIL_ALLOWED_HOSTS` gets both.
    let with_host = |router: &axum::Router, host: &'static str, uri: &'static str| {
        let request = Request::get(uri)
            .header(header::HOST, host)
            .body(Body::empty())
            .unwrap();
        let router = router.clone();
        async move {
            let response = router.oneshot(request).await.unwrap();
            let status = response.status();
            let body = response.into_body().collect().await.unwrap().to_bytes();
            (status, String::from_utf8_lossy(&body).into_owned())
        }
    };
    for uri in [
        "/",
        "/studio",
        "/sw.js",
        "/api/health",
        "/api/artworks",
        "/api/nope",
    ] {
        let (status, body) = with_host(&router, "evil.example:4780", uri).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{uri}");
        assert_eq!(body, r#"{"code":"host_not_allowed"}"#, "{uri}");
    }
    let mut named = state.clone();
    named.allowed_hosts = AllowedHosts::parse("studio.home.example");
    let named = with_web_app(named, &web);
    for uri in ["/", "/api/health"] {
        assert_eq!(
            with_host(&named, "studio.home.example", uri).await.0,
            StatusCode::OK
        );
        assert_eq!(
            with_host(&named, "studio.example.ts.net", uri).await.0,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            with_host(&named, "home.example", uri).await.0,
            StatusCode::FORBIDDEN
        );
    }

    // Without a web directory the server is the API only.
    let api_only = app(state);
    assert_eq!(
        request(&api_only, Method::GET, "/").await.status,
        StatusCode::NOT_FOUND
    );
}

/// A share from another app is answered by the app's service worker on the device. If the worker
/// is gone the POST reaches the server, which must lead back into the app, not to an error page.
#[tokio::test]
async fn a_share_that_reaches_the_server_leads_back_into_the_app() {
    let library = TempDir::new().unwrap();
    let web = TempDir::new().unwrap();
    std::fs::write(web.path().join("index.html"), INDEX).unwrap();
    let state = AppState::open(library.path()).await.unwrap();
    let router = with_web_app(state, web.path());

    // A multipart body as the share sheet sends it, with a file of some size.
    let boundary = "drawtrail-test-boundary";
    let mut body = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"drawings\"; filename=\"a.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n"
    )
    .into_bytes();
    body.extend(std::iter::repeat_n(0xAB_u8, 300_000));
    body.extend(format!("\r\n--{boundary}--\r\n").into_bytes());
    let share = Request::builder()
        .method(Method::POST)
        .uri("/share-target")
        .header(header::HOST, "127.0.0.1:4780")
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(Body::from(body))
        .unwrap();
    let response = router.clone().oneshot(share).await.unwrap();
    assert_eq!(response.status(), StatusCode::SEE_OTHER);
    assert_eq!(response.headers()[header::LOCATION], "/?shared=failed");
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");

    // Nothing was kept: files enter the library only through the ordinary import.
    for directory in ["staging", "originals"] {
        let entries = std::fs::read_dir(library.path().join(directory)).unwrap();
        assert_eq!(entries.count(), 0, "{directory}");
    }

    // Where the redirect leads is the app, with baseline security headers.
    let landed = request(&router, Method::GET, "/?shared=failed").await;
    assert_eq!(landed.status, StatusCode::OK);
    assert_eq!(landed.body, INDEX);
}

#[tokio::test]
async fn web_responses_carry_security_headers_and_enforce_cf_jwt() {
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
    use drawtrail_server::cf_jwt::{CfAccessVerifier, RsaJwk};
    use ring::{
        rand::SystemRandom,
        signature::{RSA_PKCS1_SHA256, RsaKeyPair},
    };
    use serde_json::json;

    let library = TempDir::new().unwrap();
    let web = TempDir::new().unwrap();
    std::fs::write(web.path().join("index.html"), INDEX).unwrap();
    let mut state = AppState::open(library.path()).await.unwrap();
    state.allowed_hosts = AllowedHosts::parse("drawtrail.example.dev");

    let pair = RsaKeyPair::from_pkcs8(include_bytes!("common/test_rsa_2048.pk8")).unwrap();
    let jwk = RsaJwk::from_pkcs1_der("k1", pair.public().as_ref()).unwrap();
    let issuer = "https://family.cloudflareaccess.com";
    let aud = "test-aud";
    state.cf_access = Some(std::sync::Arc::new(CfAccessVerifier::with_static_keys(
        issuer.to_owned(),
        aud.to_owned(),
        vec![jwk],
    )));

    let router = with_web_app(state, web.path());

    // Direct loopback serves the app with security headers without needing a JWT.
    let local = router
        .clone()
        .oneshot(
            Request::get("/")
                .header(header::HOST, "127.0.0.1:4780")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(local.status(), StatusCode::OK);
    assert_eq!(local.headers()[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
    assert_eq!(local.headers()[header::X_FRAME_OPTIONS], "DENY");
    assert_eq!(local.headers()[header::REFERRER_POLICY], "no-referrer");
    assert!(
        local.headers()["permissions-policy"]
            .to_str()
            .unwrap()
            .contains("camera=(self)")
    );
    assert!(
        local.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap()
            .contains("frame-ancestors 'none'")
    );

    // Proxied request without JWT fails closed with 401 and still carries security headers.
    let denied = router
        .clone()
        .oneshot(
            Request::get("/")
                .header(header::HOST, "drawtrail.example.dev")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(denied.headers()[header::X_FRAME_OPTIONS], "DENY");

    // Proxied request with a valid signed JWT succeeds.
    let exp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
        + 300;
    let h = URL_SAFE_NO_PAD
        .encode(serde_json::to_vec(&json!({ "alg": "RS256", "kid": "k1" })).unwrap());
    let p = URL_SAFE_NO_PAD.encode(
        serde_json::to_vec(&json!({
            "iss": issuer,
            "aud": aud,
            "exp": exp,
            "email": "parent@example.com"
        }))
        .unwrap(),
    );
    let input = format!("{h}.{p}");
    let mut sig = vec![0u8; pair.public().modulus_len()];
    pair.sign(
        &RSA_PKCS1_SHA256,
        &SystemRandom::new(),
        input.as_bytes(),
        &mut sig,
    )
    .unwrap();
    let jwt = format!("{input}.{}", URL_SAFE_NO_PAD.encode(sig));
    let allowed = router
        .oneshot(
            Request::get("/")
                .header(header::HOST, "drawtrail.example.dev")
                .header("cf-access-jwt-assertion", jwt)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(allowed.status(), StatusCode::OK);
}
