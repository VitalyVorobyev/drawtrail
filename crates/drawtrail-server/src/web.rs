//! Serves the built web app next to the API, so a deployment is one binary and one directory.
//!
//! Everything outside `/api` is a file of the app or, for the app's own routes, `index.html`.
//!
//! The installed app (manifest, service worker) depends on two things here. Only files under
//! `/assets/` are cached for good; everything else, `sw.js`, `manifest.webmanifest` and
//! `index.html` included, is `no-cache`, so a new build is noticed at the next look. And a share
//! from another app that reaches the server (see [`SHARE_TARGET_PATH`]) is turned into a way back
//! into the app instead of an error page.

use std::path::{Path, PathBuf};

use axum::{
    Router,
    extract::Request,
    http::{
        HeaderName, HeaderValue, Method, StatusCode,
        header::{
            CACHE_CONTROL, CONTENT_SECURITY_POLICY, LOCATION, REFERRER_POLICY,
            X_CONTENT_TYPE_OPTIONS, X_FRAME_OPTIONS,
        },
    },
    middleware::{self, Next},
    response::{IntoResponse, Response},
};
use futures_util::StreamExt;
use tower::ServiceExt;

use crate::{
    access::require_cf_access_jwt, api::app, error::ApiError, hosts::refuse_unknown_hosts,
    state::AppState,
};
use tower_http::services::{ServeDir, ServeFile};

/// Vite puts files with a content hash in their name here; they never change.
const HASHED_ASSETS_PREFIX: &str = "/assets/";

/// Where the installed app receives pictures shared from another app: the `share_target` of
/// `apps/web/public/manifest.webmanifest`. The app's service worker answers this POST on the
/// device and the server never sees it. It gets here only when the worker is gone (site data
/// cleared while the app stayed installed).
const SHARE_TARGET_PATH: &str = "/share-target";
/// Opens the app, which says that the shared pictures did not arrive and registers its worker
/// again, so the next share works.
const SHARE_FAILED_LOCATION: &str = "/?shared=failed";

const IMMUTABLE: HeaderValue = HeaderValue::from_static("public, max-age=31536000, immutable");
const REVALIDATE: HeaderValue = HeaderValue::from_static("no-cache");
const PERMISSIONS_POLICY: HeaderName = HeaderName::from_static("permissions-policy");
const PERMISSIONS_POLICY_VALUE: HeaderValue = HeaderValue::from_static(
    "geolocation=(), payment=(), usb=(), camera=(self), microphone=(self)",
);
const WEB_CSP: HeaderValue = HeaderValue::from_static(
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; \
     img-src 'self' blob: data:; media-src 'self' blob:; font-src 'self'; \
     connect-src 'self'; worker-src 'self'; manifest-src 'self'; \
     object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
);

/// Adds baseline security headers to every web response, including 401/403 refusals.
async fn add_web_security_headers(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers
        .entry(X_CONTENT_TYPE_OPTIONS)
        .or_insert(HeaderValue::from_static("nosniff"));
    headers.insert(X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    headers.insert(PERMISSIONS_POLICY, PERMISSIONS_POLICY_VALUE);
    headers.insert(CONTENT_SECURITY_POLICY, WEB_CSP);
    response
}

/// The API router with the web app in `web_dir` next to it. Unknown `/api` paths keep their
/// JSON 404. The app's files are refused, like the API, to a host the server does not answer
/// to, and require a valid Cloudflare Access JWT when configured.
pub fn with_web_app(state: AppState, web_dir: &Path) -> Router {
    let web_dir = web_dir.to_path_buf();
    let files = move |request: Request| serve(web_dir.clone(), request);
    let allowed_hosts = state.allowed_hosts.clone();
    let jwt_state = state.clone();
    let web = Router::new()
        .fallback(files)
        .layer(middleware::from_fn_with_state(
            jwt_state,
            require_cf_access_jwt,
        ))
        .layer(middleware::from_fn_with_state(
            allowed_hosts,
            refuse_unknown_hosts,
        ))
        .layer(middleware::from_fn(add_web_security_headers));
    app(state).fallback_service(web)
}

async fn serve(web_dir: PathBuf, request: Request) -> Response {
    // The API answers for everything under its prefix, including what the router's nesting
    // leaves to this fallback (`/api/`).
    let path = request.uri().path();
    if path == "/api" || path.starts_with("/api/") {
        return ApiError::not_found().into_response();
    }
    if request.method() == Method::POST && path == SHARE_TARGET_PATH {
        // Read the upload to its end, keeping nothing: a browser that is cut off while sending
        // shows an error instead of following the redirect.
        let mut body = request.into_body().into_data_stream();
        while body.next().await.is_some_and(|chunk| chunk.is_ok()) {}
        return (
            StatusCode::SEE_OTHER,
            [
                (LOCATION, HeaderValue::from_static(SHARE_FAILED_LOCATION)),
                (CACHE_CONTROL, HeaderValue::from_static("no-store")),
            ],
        )
            .into_response();
    }
    if !matches!(*request.method(), Method::GET | Method::HEAD) {
        return StatusCode::METHOD_NOT_ALLOWED.into_response();
    }
    let hashed = request.uri().path().starts_with(HASHED_ASSETS_PREFIX);
    let index = ServeFile::new(web_dir.join("index.html"));
    let result = if hashed {
        // A missing hashed file is a real 404: answering with the app would poison caches.
        ServeDir::new(&web_dir).oneshot(request).await
    } else {
        ServeDir::new(&web_dir)
            .fallback(index)
            .oneshot(request)
            .await
    };
    let mut response = match result {
        Ok(response) => response.into_response(),
        Err(never) => match never {},
    };
    let cache = if hashed && response.status().is_success() {
        IMMUTABLE
    } else {
        // `index.html` names the current hashed files, so it must always be asked for again.
        REVALIDATE
    };
    let headers = response.headers_mut();
    headers.insert(CACHE_CONTROL, cache);
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    response
}
