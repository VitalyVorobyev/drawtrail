//! Server configuration, read from the environment.

use std::path::PathBuf;

/// Default listen address. Loopback only until the access model of ADR 0007 is implemented.
pub const DEFAULT_ADDR: &str = "127.0.0.1:4780";

/// Default library directory, relative to the working directory. Git-ignored.
pub const DEFAULT_LIBRARY: &str = "./library";

/// Where `bun run build` puts the web app, relative to the repository root. Served when it
/// exists and `DRAWTRAIL_WEB_DIR` is not set.
pub const DEFAULT_WEB_DIR: &str = "apps/web/dist";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    /// Directory holding the database and the media store.
    pub library_dir: PathBuf,
    /// Address the server listens on.
    pub addr: String,
    /// Directory holding the built web app; `None` serves the API only.
    pub web_dir: Option<PathBuf>,
}

impl Config {
    /// Reads `DRAWTRAIL_LIBRARY`, `DRAWTRAIL_ADDR` and `DRAWTRAIL_WEB_DIR`.
    pub fn from_env() -> Self {
        let mut config = Self::from_lookup(|key| std::env::var(key).ok());
        if config.web_dir.is_none() && PathBuf::from(DEFAULT_WEB_DIR).join("index.html").is_file() {
            config.web_dir = Some(PathBuf::from(DEFAULT_WEB_DIR));
        }
        config
    }

    fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Self {
        let get = |key: &str| lookup(key).filter(|value| !value.is_empty());
        Self {
            library_dir: PathBuf::from(
                get("DRAWTRAIL_LIBRARY").unwrap_or_else(|| DEFAULT_LIBRARY.to_owned()),
            ),
            addr: get("DRAWTRAIL_ADDR").unwrap_or_else(|| DEFAULT_ADDR.to_owned()),
            web_dir: get("DRAWTRAIL_WEB_DIR").map(PathBuf::from),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_apply_when_unset_or_empty() {
        let config = Config::from_lookup(|key| (key == "DRAWTRAIL_ADDR").then(String::new));
        assert_eq!(config.library_dir, PathBuf::from(DEFAULT_LIBRARY));
        assert_eq!(config.addr, DEFAULT_ADDR);
        assert_eq!(config.web_dir, None);
    }

    #[test]
    fn environment_overrides_defaults() {
        let config = Config::from_lookup(|key| match key {
            "DRAWTRAIL_LIBRARY" => Some("/tmp/lib".to_owned()),
            "DRAWTRAIL_ADDR" => Some("127.0.0.1:1".to_owned()),
            "DRAWTRAIL_WEB_DIR" => Some("/tmp/web".to_owned()),
            _ => None,
        });
        assert_eq!(config.library_dir, PathBuf::from("/tmp/lib"));
        assert_eq!(config.addr, "127.0.0.1:1");
        assert_eq!(config.web_dir, Some(PathBuf::from("/tmp/web")));
    }
}
