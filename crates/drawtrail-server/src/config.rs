//! Server configuration, read from the environment.

use std::{fmt, path::PathBuf, time::Duration};

use crate::{
    access::WriteAccess,
    cf_jwt::CfAccessConfig,
    hosts::{self, AllowedHosts},
};

/// Default listen address: loopback, with Cloudflare Tunnel or another reverse proxy in front
/// (ADR 0007, ADR 0015, docs/DEPLOYMENT.md).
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

/// Optional Cloudflare Access service token sent by a replica on every request (ADR 0015).
#[derive(Clone, PartialEq, Eq)]
pub struct AccessServiceToken {
    pub client_id: String,
    pub client_secret: String,
}

impl fmt::Debug for AccessServiceToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AccessServiceToken")
            .field("client_id", &self.client_id)
            .field("client_secret", &"[redacted]")
            .finish()
    }
}

/// Optional Google Photos Picker API OAuth client (ADR 0016).
#[derive(Clone, PartialEq, Eq)]
pub struct GooglePhotosConfig {
    pub client_id: String,
    pub client_secret: String,
    pub redirect_uri: Option<String>,
}

impl fmt::Debug for GooglePhotosConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("GooglePhotosConfig")
            .field("client_id", &self.client_id)
            .field("client_secret", &"[redacted]")
            .field("redirect_uri", &self.redirect_uri)
            .finish()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReplicaConfig {
    /// Base URL of the primary, without a trailing slash: `https://drawtrail.example.dev`.
    pub primary_url: String,
    /// Pause between pulls.
    pub interval: Duration,
    /// Optional Cloudflare Access service token headers for non-browser replica access.
    pub cf_access_token: Option<AccessServiceToken>,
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
    /// Host names allowed besides `localhost` and loopback IPs (plus LAN IPs on non-loopback bind).
    pub allowed_hosts: AllowedHosts,
    /// Who may mutate a primary library (`DRAWTRAIL_WRITER_EMAILS`,
    /// `DRAWTRAIL_WRITER_SERVICE_TOKENS`, `DRAWTRAIL_UPLOAD_SERVICE_TOKENS`,
    /// `DRAWTRAIL_REPLICA_SERVICE_TOKENS`).
    pub write_access: WriteAccess,
    /// Optional Cloudflare Access JWT verification settings (`DRAWTRAIL_CF_ACCESS_TEAM` /
    /// `DRAWTRAIL_CF_ACCESS_AUD`).
    pub cf_access: Option<CfAccessConfig>,
    /// Optional Google Photos Picker API OAuth client (`DRAWTRAIL_GOOGLE_CLIENT_ID` /
    /// `DRAWTRAIL_GOOGLE_CLIENT_SECRET` / `DRAWTRAIL_GOOGLE_REDIRECT_URI`).
    pub google_photos: Option<GooglePhotosConfig>,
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
    /// `DRAWTRAIL_PRIMARY_URL`, `DRAWTRAIL_SYNC_INTERVAL_SECS`, `DRAWTRAIL_ALLOWED_HOSTS`,
    /// `DRAWTRAIL_WRITER_EMAILS`, `DRAWTRAIL_WRITER_SERVICE_TOKENS`,
    /// `DRAWTRAIL_UPLOAD_SERVICE_TOKENS`, `DRAWTRAIL_REPLICA_SERVICE_TOKENS`,
    /// `DRAWTRAIL_CF_ACCESS_TEAM`, `DRAWTRAIL_CF_ACCESS_AUD`,
    /// `DRAWTRAIL_CF_ACCESS_CLIENT_ID` and `DRAWTRAIL_CF_ACCESS_CLIENT_SECRET`.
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
        let addr = get("DRAWTRAIL_ADDR").unwrap_or_else(|| DEFAULT_ADDR.to_owned());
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
                let cf_access_token = match (
                    get("DRAWTRAIL_CF_ACCESS_CLIENT_ID"),
                    get("DRAWTRAIL_CF_ACCESS_CLIENT_SECRET"),
                ) {
                    (None, None) => None,
                    (Some(client_id), Some(client_secret)) => Some(AccessServiceToken {
                        client_id,
                        client_secret,
                    }),
                    (Some(_), None) => return Err(invalid("DRAWTRAIL_CF_ACCESS_CLIENT_SECRET")),
                    (None, Some(_)) => return Err(invalid("DRAWTRAIL_CF_ACCESS_CLIENT_ID")),
                };
                if cf_access_token.is_some() && !primary_url.starts_with("https://") {
                    return Err(invalid("DRAWTRAIL_PRIMARY_URL"));
                }
                Role::Replica(ReplicaConfig {
                    primary_url,
                    interval: Duration::from_secs(interval),
                    cf_access_token,
                })
            }
            Some(_) => return Err(invalid("DRAWTRAIL_ROLE")),
        };
        let cf_access = match (
            get("DRAWTRAIL_CF_ACCESS_TEAM"),
            get("DRAWTRAIL_CF_ACCESS_AUD"),
        ) {
            (None, None) => None,
            (Some(team), Some(aud)) => Some(CfAccessConfig::new(&team, &aud).map_err(invalid)?),
            (Some(_), None) => return Err(invalid("DRAWTRAIL_CF_ACCESS_AUD")),
            (None, Some(_)) => return Err(invalid("DRAWTRAIL_CF_ACCESS_TEAM")),
        };
        let google_photos = match (
            get("DRAWTRAIL_GOOGLE_CLIENT_ID"),
            get("DRAWTRAIL_GOOGLE_CLIENT_SECRET"),
        ) {
            (None, None) => None,
            (Some(client_id), Some(client_secret)) => {
                let redirect_uri = match get("DRAWTRAIL_GOOGLE_REDIRECT_URI") {
                    None => None,
                    Some(uri) if uri.starts_with("http://") || uri.starts_with("https://") => {
                        Some(uri)
                    }
                    Some(_) => return Err(invalid("DRAWTRAIL_GOOGLE_REDIRECT_URI")),
                };
                Some(GooglePhotosConfig {
                    client_id,
                    client_secret,
                    redirect_uri,
                })
            }
            (Some(_), None) => return Err(invalid("DRAWTRAIL_GOOGLE_CLIENT_SECRET")),
            (None, Some(_)) => return Err(invalid("DRAWTRAIL_GOOGLE_CLIENT_ID")),
        };
        let allow_lan_ips = !hosts::is_loopback_bind_addr(&addr);
        Ok(Self {
            library_dir: PathBuf::from(
                get("DRAWTRAIL_LIBRARY").unwrap_or_else(|| DEFAULT_LIBRARY.to_owned()),
            ),
            addr,
            web_dir: get("DRAWTRAIL_WEB_DIR").map(PathBuf::from),
            role,
            allowed_hosts: AllowedHosts::parse(&get("DRAWTRAIL_ALLOWED_HOSTS").unwrap_or_default())
                .with_lan_ips(allow_lan_ips),
            write_access: WriteAccess::from_all_lists(
                &get("DRAWTRAIL_WRITER_EMAILS").unwrap_or_default(),
                &get("DRAWTRAIL_WRITER_SERVICE_TOKENS").unwrap_or_default(),
                &get("DRAWTRAIL_UPLOAD_SERVICE_TOKENS").unwrap_or_default(),
                &get("DRAWTRAIL_REPLICA_SERVICE_TOKENS").unwrap_or_default(),
            ),
            cf_access,
            google_photos,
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
        assert_eq!(config.write_access, WriteAccess::Open);
        assert_eq!(config.cf_access, None);
        assert_eq!(config.google_photos, None);
    }

    #[test]
    fn google_photos_config_must_be_a_valid_pair() {
        let config = Config::from_lookup(lookup(&[
            ("DRAWTRAIL_GOOGLE_CLIENT_ID", "gid-123"),
            ("DRAWTRAIL_GOOGLE_CLIENT_SECRET", "gsecret-456"),
            (
                "DRAWTRAIL_GOOGLE_REDIRECT_URI",
                "https://studio.example/api/google-photos/callback",
            ),
        ]))
        .unwrap();
        let gp = config.google_photos.expect("google photos configured");
        assert_eq!(gp.client_id, "gid-123");
        assert!(!format!("{gp:?}").contains("gsecret-456"));
        assert!(format!("{gp:?}").contains("[redacted]"));

        let variable =
            |pairs: &[(&str, &str)]| Config::from_lookup(lookup(pairs)).unwrap_err().variable;
        assert_eq!(
            variable(&[("DRAWTRAIL_GOOGLE_CLIENT_ID", "gid-123")]),
            "DRAWTRAIL_GOOGLE_CLIENT_SECRET"
        );
        assert_eq!(
            variable(&[("DRAWTRAIL_GOOGLE_CLIENT_SECRET", "gsecret-456")]),
            "DRAWTRAIL_GOOGLE_CLIENT_ID"
        );
        assert_eq!(
            variable(&[
                ("DRAWTRAIL_GOOGLE_CLIENT_ID", "gid-123"),
                ("DRAWTRAIL_GOOGLE_CLIENT_SECRET", "gsecret-456"),
                ("DRAWTRAIL_GOOGLE_REDIRECT_URI", "ftp://bad"),
            ]),
            "DRAWTRAIL_GOOGLE_REDIRECT_URI"
        );
    }

    #[test]
    fn writer_and_scoped_token_lists_restrict_primary_access() {
        let config = Config::from_lookup(lookup(&[
            (
                "DRAWTRAIL_WRITER_EMAILS",
                "parent@example.com, artist@example.com",
            ),
            ("DRAWTRAIL_WRITER_SERVICE_TOKENS", "writer-id"),
            ("DRAWTRAIL_UPLOAD_SERVICE_TOKENS", "shortcut-id"),
            ("DRAWTRAIL_REPLICA_SERVICE_TOKENS", "replica-id"),
        ]))
        .unwrap();
        assert!(matches!(
            config.write_access,
            WriteAccess::Restricted { .. }
        ));
    }

    #[test]
    fn lan_ips_allowed_only_on_non_loopback_bind_addr() {
        let loopback =
            Config::from_lookup(lookup(&[("DRAWTRAIL_ADDR", "127.0.0.1:4780")])).unwrap();
        assert!(!loopback.allowed_hosts.allows("192.168.1.20:4780"));
        assert!(!loopback.allowed_hosts.allows("macbook.local:4780"));

        let lan = Config::from_lookup(lookup(&[("DRAWTRAIL_ADDR", "0.0.0.0:4780")])).unwrap();
        assert!(lan.allowed_hosts.allows("192.168.1.20:4780"));
        assert!(!lan.allowed_hosts.allows("evil.local:4780"));
    }

    #[test]
    fn cf_access_jwt_settings_must_be_a_valid_pair() {
        let config = Config::from_lookup(lookup(&[
            ("DRAWTRAIL_CF_ACCESS_TEAM", "my-team"),
            ("DRAWTRAIL_CF_ACCESS_AUD", "aud-123"),
        ]))
        .unwrap();
        assert_eq!(
            config.cf_access,
            Some(CfAccessConfig {
                team: "my-team".to_owned(),
                aud: "aud-123".to_owned(),
            })
        );

        let variable =
            |pairs: &[(&str, &str)]| Config::from_lookup(lookup(pairs)).unwrap_err().variable;
        assert_eq!(
            variable(&[("DRAWTRAIL_CF_ACCESS_TEAM", "my-team")]),
            "DRAWTRAIL_CF_ACCESS_AUD"
        );
        assert_eq!(
            variable(&[("DRAWTRAIL_CF_ACCESS_AUD", "aud-123")]),
            "DRAWTRAIL_CF_ACCESS_TEAM"
        );
        assert_eq!(
            variable(&[
                ("DRAWTRAIL_CF_ACCESS_TEAM", "evil.example/"),
                ("DRAWTRAIL_CF_ACCESS_AUD", "aud-123"),
            ]),
            "DRAWTRAIL_CF_ACCESS_TEAM"
        );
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
            ("DRAWTRAIL_PRIMARY_URL", "https://drawtrail.example.dev/"),
        ]))
        .unwrap();
        assert_eq!(
            replica.role,
            Role::Replica(ReplicaConfig {
                primary_url: "https://drawtrail.example.dev".to_owned(),
                interval: Duration::from_secs(DEFAULT_SYNC_INTERVAL_SECS),
                cf_access_token: None,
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
        assert_eq!(timed.cf_access_token, None);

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

    #[test]
    fn replica_cf_access_token_must_be_set_as_a_pair_and_use_https() {
        let both = Config::from_lookup(lookup(&[
            ("DRAWTRAIL_ROLE", "replica"),
            ("DRAWTRAIL_PRIMARY_URL", "https://drawtrail.example.dev"),
            ("DRAWTRAIL_CF_ACCESS_CLIENT_ID", "id-123"),
            ("DRAWTRAIL_CF_ACCESS_CLIENT_SECRET", "super-secret"),
        ]))
        .unwrap();
        let Role::Replica(both) = both.role else {
            panic!("a replica");
        };
        let token = both.cf_access_token.expect("token present");
        assert_eq!(token.client_id, "id-123");
        assert_eq!(token.client_secret, "super-secret");
        assert!(!format!("{token:?}").contains("super-secret"));
        assert!(format!("{token:?}").contains("[redacted]"));

        let variable =
            |pairs: &[(&str, &str)]| Config::from_lookup(lookup(pairs)).unwrap_err().variable;
        assert_eq!(
            variable(&[
                ("DRAWTRAIL_ROLE", "replica"),
                ("DRAWTRAIL_PRIMARY_URL", "https://drawtrail.example.dev"),
                ("DRAWTRAIL_CF_ACCESS_CLIENT_ID", "id-123"),
            ]),
            "DRAWTRAIL_CF_ACCESS_CLIENT_SECRET"
        );
        assert_eq!(
            variable(&[
                ("DRAWTRAIL_ROLE", "replica"),
                ("DRAWTRAIL_PRIMARY_URL", "https://drawtrail.example.dev"),
                ("DRAWTRAIL_CF_ACCESS_CLIENT_SECRET", "super-secret"),
            ]),
            "DRAWTRAIL_CF_ACCESS_CLIENT_ID"
        );
        assert_eq!(
            variable(&[
                ("DRAWTRAIL_ROLE", "replica"),
                ("DRAWTRAIL_PRIMARY_URL", "http://drawtrail.example.dev"),
                ("DRAWTRAIL_CF_ACCESS_CLIENT_ID", "id-123"),
                ("DRAWTRAIL_CF_ACCESS_CLIENT_SECRET", "super-secret"),
            ]),
            "DRAWTRAIL_PRIMARY_URL"
        );
    }
}
