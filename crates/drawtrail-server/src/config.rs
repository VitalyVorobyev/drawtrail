//! Server configuration, read from the environment.

use std::{fmt, path::PathBuf, time::Duration};

use crate::hosts::AllowedHosts;

/// Default listen address: loopback, with Tailscale Serve in front (ADR 0007, docs/DEPLOYMENT.md).
pub const DEFAULT_ADDR: &str = "127.0.0.1:4780";

/// Default library directory, relative to the working directory. Git-ignored.
pub const DEFAULT_LIBRARY: &str = "./library";

/// Where `bun run build` puts the web app, relative to the repository root. Served when it
/// exists and `DRAWTRAIL_WEB_DIR` is not set.
pub const DEFAULT_WEB_DIR: &str = "apps/web/dist";

/// How often a replica pulls from its primary, in seconds.
pub const DEFAULT_SYNC_INTERVAL_SECS: u64 = 300;

/// What this server does with its library (ADR 0012).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Role {
    /// The only writer.
    Primary,
    /// A read-only copy that pulls from a primary.
    Replica(ReplicaConfig),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReplicaConfig {
    /// Base URL of the primary, without a trailing slash: `https://mini.example.ts.net`.
    pub primary_url: String,
    /// Pause between pulls.
    pub interval: Duration,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    /// Directory holding the database and the media store.
    pub library_dir: PathBuf,
    /// Address the server listens on.
    pub addr: String,
    /// Directory holding the built web app; `None` serves the API only.
    pub web_dir: Option<PathBuf>,
    pub role: Role,
    /// Host names allowed besides `localhost`, IP addresses, `*.ts.net` and `*.local`.
    pub allowed_hosts: AllowedHosts,
}

/// A setting that cannot be used. Names the variable; never echoes its value.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConfigError {
    pub variable: &'static str,
}

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "invalid or missing setting {}", self.variable)
    }
}

impl std::error::Error for ConfigError {}

impl Config {
    /// Reads `DRAWTRAIL_LIBRARY`, `DRAWTRAIL_ADDR`, `DRAWTRAIL_WEB_DIR`, `DRAWTRAIL_ROLE`,
    /// `DRAWTRAIL_PRIMARY_URL`, `DRAWTRAIL_SYNC_INTERVAL_SECS` and `DRAWTRAIL_ALLOWED_HOSTS`.
    pub fn from_env() -> Result<Self, ConfigError> {
        let mut config = Self::from_lookup(|key| std::env::var(key).ok())?;
        if config.web_dir.is_none() && PathBuf::from(DEFAULT_WEB_DIR).join("index.html").is_file() {
            config.web_dir = Some(PathBuf::from(DEFAULT_WEB_DIR));
        }
        Ok(config)
    }

    pub fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let get = |key: &str| {
            lookup(key)
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty())
        };
        let invalid = |variable| ConfigError { variable };
        let role = match get("DRAWTRAIL_ROLE").as_deref() {
            None | Some("primary") => Role::Primary,
            Some("replica") => {
                let primary_url = get("DRAWTRAIL_PRIMARY_URL")
                    .map(|url| url.trim_end_matches('/').to_owned())
                    .filter(|url| url.starts_with("http://") || url.starts_with("https://"))
                    .ok_or(invalid("DRAWTRAIL_PRIMARY_URL"))?;
                let interval = match get("DRAWTRAIL_SYNC_INTERVAL_SECS") {
                    None => DEFAULT_SYNC_INTERVAL_SECS,
                    Some(text) => text
                        .parse()
                        .ok()
                        .filter(|secs| *secs > 0)
                        .ok_or(invalid("DRAWTRAIL_SYNC_INTERVAL_SECS"))?,
                };
                Role::Replica(ReplicaConfig {
                    primary_url,
                    interval: Duration::from_secs(interval),
                })
            }
            Some(_) => return Err(invalid("DRAWTRAIL_ROLE")),
        };
        Ok(Self {
            library_dir: PathBuf::from(
                get("DRAWTRAIL_LIBRARY").unwrap_or_else(|| DEFAULT_LIBRARY.to_owned()),
            ),
            addr: get("DRAWTRAIL_ADDR").unwrap_or_else(|| DEFAULT_ADDR.to_owned()),
            web_dir: get("DRAWTRAIL_WEB_DIR").map(PathBuf::from),
            role,
            allowed_hosts: AllowedHosts::parse(&get("DRAWTRAIL_ALLOWED_HOSTS").unwrap_or_default()),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lookup<'a>(pairs: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
        move |key| {
            pairs
                .iter()
                .find(|(name, _)| *name == key)
                .map(|(_, value)| (*value).to_owned())
        }
    }

    #[test]
    fn defaults_apply_when_unset_or_empty() {
        let config = Config::from_lookup(lookup(&[("DRAWTRAIL_ADDR", "")])).unwrap();
        assert_eq!(config.library_dir, PathBuf::from(DEFAULT_LIBRARY));
        assert_eq!(config.addr, DEFAULT_ADDR);
        assert_eq!(config.web_dir, None);
        assert_eq!(config.role, Role::Primary);
        assert_eq!(config.allowed_hosts, AllowedHosts::default());
    }

    #[test]
    fn environment_overrides_defaults() {
        let config = Config::from_lookup(lookup(&[
            ("DRAWTRAIL_LIBRARY", "/tmp/lib"),
            ("DRAWTRAIL_ADDR", "127.0.0.1:1"),
            ("DRAWTRAIL_WEB_DIR", "/tmp/web"),
            ("DRAWTRAIL_ROLE", "primary"),
            ("DRAWTRAIL_ALLOWED_HOSTS", "studio.home.example"),
        ]))
        .unwrap();
        assert!(config.allowed_hosts.allows("studio.home.example:4780"));
        assert_eq!(config.library_dir, PathBuf::from("/tmp/lib"));
        assert_eq!(config.addr, "127.0.0.1:1");
        assert_eq!(config.web_dir, Some(PathBuf::from("/tmp/web")));
        assert_eq!(config.role, Role::Primary);
    }

    #[test]
    fn a_replica_needs_a_primary_url() {
        let replica = Config::from_lookup(lookup(&[
            ("DRAWTRAIL_ROLE", "replica"),
            ("DRAWTRAIL_PRIMARY_URL", "https://mini.example.ts.net/"),
        ]))
        .unwrap();
        assert_eq!(
            replica.role,
            Role::Replica(ReplicaConfig {
                primary_url: "https://mini.example.ts.net".to_owned(),
                interval: Duration::from_secs(DEFAULT_SYNC_INTERVAL_SECS),
            })
        );

        let timed = Config::from_lookup(lookup(&[
            ("DRAWTRAIL_ROLE", "replica"),
            ("DRAWTRAIL_PRIMARY_URL", "http://127.0.0.1:4780"),
            ("DRAWTRAIL_SYNC_INTERVAL_SECS", "30"),
        ]))
        .unwrap();
        let Role::Replica(timed) = timed.role else {
            panic!("a replica");
        };
        assert_eq!(timed.interval, Duration::from_secs(30));

        let variable =
            |pairs: &[(&str, &str)]| Config::from_lookup(lookup(pairs)).unwrap_err().variable;
        assert_eq!(
            variable(&[("DRAWTRAIL_ROLE", "replica")]),
            "DRAWTRAIL_PRIMARY_URL"
        );
        assert_eq!(
            variable(&[
                ("DRAWTRAIL_ROLE", "replica"),
                ("DRAWTRAIL_PRIMARY_URL", "mini")
            ]),
            "DRAWTRAIL_PRIMARY_URL"
        );
        assert_eq!(
            variable(&[
                ("DRAWTRAIL_ROLE", "replica"),
                ("DRAWTRAIL_PRIMARY_URL", "http://mini"),
                ("DRAWTRAIL_SYNC_INTERVAL_SECS", "0"),
            ]),
            "DRAWTRAIL_SYNC_INTERVAL_SECS"
        );
        assert_eq!(variable(&[("DRAWTRAIL_ROLE", "mirror")]), "DRAWTRAIL_ROLE");
    }
}
