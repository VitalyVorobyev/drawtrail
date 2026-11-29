//! Serves the built web app next to the API, so a deployment is one binary and one directory.
//!
//! Everything outside `/api` is a file of the app or, for the app's own routes, `index.html`.

use std::path::{Path, PathBuf};

use axum::{
    Router,
    extract::Request,
    http::{
        HeaderValue, Method, StatusCode,
        header::{CACHE_CONTROL, X_CONTENT_TYPE_OPTIONS},
    },
    response::{IntoResponse, Response},
};
use tower::ServiceExt;

use crate::error::ApiError;
use tower_http::services::{ServeDir, ServeFile};

/// Vite puts files with a content hash in their name here; they never change.
const HASHED_ASSETS_PREFIX: &str = "/assets/";

const IMMUTABLE: HeaderValue = HeaderValue::from_static("public, max-age=31536000, immutable");
const REVALIDATE: HeaderValue = HeaderValue::from_static("no-cache");

/// Adds the web app in `web_dir` to the API router. Unknown `/api` paths keep their JSON 404.
pub fn with_web_app(api: Router, web_dir: &Path) -> Router {
    let web_dir = web_dir.to_path_buf();
    api.fallback(move |request: Request| serve(web_dir.clone(), request))
}

async fn serve(web_dir: PathBuf, request: Request) -> Response {
    // The API answers for everything under its prefix, including what the router's nesting
    // leaves to this fallback (`/api/`).
    let path = request.uri().path();
    if path == "/api" || path.starts_with("/api/") {
        return ApiError::not_found().into_response();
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
