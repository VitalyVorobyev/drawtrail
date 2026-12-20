//! DrawTrail home server: library, media store, derivatives and the JSON API.
//!
//! Features arrive per `docs/BACKLOG.md`.

pub mod access;
pub mod api;
pub mod cf_jwt;
pub mod cli;
pub mod config;
pub mod correction;
pub mod dates;
pub mod db;
pub mod derivatives;
pub mod dump;
pub mod error;
pub mod exif;
pub mod export;
pub mod google_photos;
mod heif;
pub mod hosts;
pub mod import;
pub mod media;
pub mod pin;
pub mod restore;
pub mod state;
pub mod sync;
pub mod verify;
pub mod web;

pub use api::{app, openapi_json};
pub use config::Config;
pub use state::AppState;
