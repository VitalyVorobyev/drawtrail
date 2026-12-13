//! One line on stderr per API request: method, route, status, time taken and request size.
//!
//! The route is the pattern the request matched (`/api/artworks/{id}`), never the path as
//! sent and never its query string, which may carry tag labels. Health checks and pictures
//! (thumbnails, previews, originals) are left out: a wall of drawings asks for hundreds.

use std::time::Instant;

use axum::{
    extract::{MatchedPath, Request},
    http::{Method, header::CONTENT_LENGTH},
    middleware::Next,
    response::Response,
};

/// Route patterns that are not logged when read.
fn quiet(method: &Method, route: &str) -> bool {
    let reads = matches!(*method, Method::GET | Method::HEAD);
    route == "/api/health"
        || (reads
            && (route.starts_with("/api/media/")
                || route == "/api/pages/{id}/thumb"
                || route == "/api/pages/{id}/preview"))
}

pub async fn log_request(request: Request, next: Next) -> Response {
    let method = request.method().clone();
    // Unmatched requests (the API's 404) have no pattern; their path is not logged either.
    let route = request
        .extensions()
        .get::<MatchedPath>()
        .map_or_else(|| "-".to_owned(), |path| path.as_str().to_owned());
    if quiet(&method, &route) {
        return next.run(request).await;
    }
    let length = request
        .headers()
        .get(CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .map_or_else(|| "-".to_owned(), |length| length.to_string());
    let started = Instant::now();
    let response = next.run(request).await;
    // Until the response starts: a streamed body (a download) may take longer to finish.
    eprintln!(
        "http: {method} {route} {} {}ms {length}",
        response.status().as_u16(),
        started.elapsed().as_millis()
    );
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pictures_and_health_checks_are_quiet() {
        for route in [
            "/api/media/{sha256}/thumb",
            "/api/media/{sha256}/preview",
            "/api/media/{sha256}/original",
            "/api/pages/{id}/thumb",
            "/api/pages/{id}/preview",
            "/api/health",
        ] {
            assert!(quiet(&Method::GET, route), "{route}");
        }
        assert!(!quiet(&Method::GET, "/api/artworks"));
        assert!(!quiet(&Method::POST, "/api/artworks"));
        assert!(!quiet(&Method::GET, "-"));
    }
}
