//! Server configuration, read from the environment.

use std::path::PathBuf;

/// Default listen address. Loopback only until the access model of ADR 0007 is implemented.
pub const DEFAULT_ADDR: &str = "127.0.0.1:4780";

/// Default library directory, relative to the working directory. Git-ignored.
pub const DEFAULT_LIBRARY: &str = "./library";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    /// Directory holding the database and the media store.
    pub library_dir: PathBuf,
    /// Address the server listens on.
    pub addr: String,
}

impl Config {
    /// Reads `DRAWTRAIL_LIBRARY` and `DRAWTRAIL_ADDR`.
    pub fn from_env() -> Self {
        Self::from_lookup(|key| std::env::var(key).ok())
    }

    fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Self {
        let get = |key: &str| lookup(key).filter(|value| !value.is_empty());
        Self {
            library_dir: PathBuf::from(
                get("DRAWTRAIL_LIBRARY").unwrap_or_else(|| DEFAULT_LIBRARY.to_owned()),
            ),
            addr: get("DRAWTRAIL_ADDR").unwrap_or_else(|| DEFAULT_ADDR.to_owned()),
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
    }

    #[test]
    fn environment_overrides_defaults() {
        let config = Config::from_lookup(|key| match key {
            "DRAWTRAIL_LIBRARY" => Some("/tmp/lib".to_owned()),
            "DRAWTRAIL_ADDR" => Some("127.0.0.1:1".to_owned()),
            _ => None,
        });
        assert_eq!(config.library_dir, PathBuf::from("/tmp/lib"));
        assert_eq!(config.addr, "127.0.0.1:1");
    }
}
