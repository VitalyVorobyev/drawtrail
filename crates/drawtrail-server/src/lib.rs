//! DrawTrail home server: library, media store, derivatives and the JSON API.
//!
//! Features arrive per `docs/BACKLOG.md`.

pub mod api;
pub mod config;
pub mod correction;
pub mod dates;
pub mod db;
pub mod derivatives;
pub mod error;
pub mod import;
pub mod media;
pub mod pin;
pub mod state;
pub mod web;

pub use api::{app, openapi_json};
pub use config::Config;
pub use state::AppState;
