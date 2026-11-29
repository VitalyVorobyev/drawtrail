//! DrawTrail home server.
//!
//! The skeleton exposes only the health endpoint. Features arrive per `docs/BACKLOG.md`.

use axum::{Json, Router, routing::get};
use serde::Serialize;

/// Default listen address. Loopback only until the access model of ADR 0007 is implemented.
pub const DEFAULT_ADDR: &str = "127.0.0.1:4780";

#[derive(Debug, Serialize)]
struct Health {
    status: &'static str,
    version: &'static str,
}

async fn health() -> Json<Health> {
    Json(Health {
        status: "ok",
        version: env!("CARGO_PKG_VERSION"),
    })
}

/// Builds the application router.
pub fn app() -> Router {
    Router::new().route("/api/health", get(health))
}

#[cfg(test)]
mod tests {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use super::app;

    #[tokio::test]
    async fn health_reports_ok() {
        let response = app()
            .oneshot(Request::get("/api/health").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["status"], "ok");
    }
}
