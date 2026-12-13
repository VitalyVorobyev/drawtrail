//! DrawTrail home server: library, media store, derivatives and the JSON API.
//!
//! Features arrive per `docs/BACKLOG.md`.

pub mod api;
pub mod cli;
pub mod config;
pub mod correction;
pub mod dates;
pub mod db;
pub mod derivatives;
pub mod dump;
pub mod error;
pub mod export;
// Only the macOS HEIC path reads it.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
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
