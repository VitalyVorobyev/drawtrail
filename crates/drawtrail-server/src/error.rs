//! API errors: a status, a machine-readable code and optional data. Never prose.

use std::fmt::Display;

use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::Serialize;
use utoipa::ToSchema;

/// Error body returned by every endpoint.
#[derive(Debug, Serialize, ToSchema)]
pub struct ErrorBody {
    /// Stable machine-readable code, e.g. `not_found`, `invalid_request`.
    pub code: String,
    /// The request field the error refers to, when there is one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
}

#[derive(Debug)]
pub struct ApiError {
    status: StatusCode,
    code: &'static str,
    field: Option<&'static str>,
}

impl ApiError {
    pub const fn new(status: StatusCode, code: &'static str) -> Self {
        Self {
            status,
            code,
            field: None,
        }
    }

    pub const fn with_field(mut self, field: &'static str) -> Self {
        self.field = Some(field);
        self
    }

    pub const fn not_found() -> Self {
        Self::new(StatusCode::NOT_FOUND, "not_found")
    }

    /// A request field is missing or malformed.
    pub const fn invalid(field: &'static str) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "invalid_request").with_field(field)
    }

    /// A referenced profile does not exist.
    pub const fn unknown_profile(field: &'static str) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "unknown_profile").with_field(field)
    }

    /// Logs the cause (never user content) and returns an opaque `internal` error.
    pub fn internal(context: &'static str, cause: impl Display) -> Self {
        eprintln!("error: {context}: {cause}");
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "internal")
    }

    pub const fn status(&self) -> StatusCode {
        self.status
    }

    pub const fn code(&self) -> &'static str {
        self.code
    }
}

impl From<sqlx::Error> for ApiError {
    fn from(err: sqlx::Error) -> Self {
        Self::internal("database", err)
    }
}

impl From<std::io::Error> for ApiError {
    fn from(err: std::io::Error) -> Self {
        Self::internal("io", err)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = ErrorBody {
            code: self.code.to_owned(),
            field: self.field.map(str::to_owned),
        };
        (self.status, Json(body)).into_response()
    }
}
