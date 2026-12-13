//! The names this server answers to (ADR 0007).
//!
//! Every request, reads included, must name an allowed host in `Host` and in every entry of
//! `X-Forwarded-Host`; otherwise `403 { "code": "host_not_allowed" }`. This stops DNS
//! rebinding: a page at `http://evil.example:4780` whose name is pointed at `127.0.0.1` sends
//! an `Origin` that matches its `Host`, so the Origin rule alone would let it in, but its host
//! is not one of these.
//!
//! Allowed: `localhost`, any IP address (rebinding needs a name, and the home-network mode
//! uses addresses), names under `.ts.net` (Tailscale) and `.local` (the Mac's own network
//! name), and the names listed in `DRAWTRAIL_ALLOWED_HOSTS`.

use std::{
    net::{Ipv4Addr, Ipv6Addr},
    sync::Arc,
};

use axum::{
    extract::{Request, State},
    http::{HeaderMap, header::HOST},
    middleware::Next,
    response::{IntoResponse, Response},
};

use crate::api::forbidden;

/// Names allowed on top of the built-in ones, lower-case, without ports.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AllowedHosts(Arc<[String]>);

impl AllowedHosts {
    /// From the comma-separated `DRAWTRAIL_ALLOWED_HOSTS`. Empty entries are ignored; a port
    /// given with a name is dropped (ports are not checked).
    pub fn parse(list: &str) -> Self {
        Self(
            list.split(',')
                .filter_map(|entry| host_name(entry.trim()))
                .collect(),
        )
    }

    /// Whether `authority` (a `Host` value: a name or address, perhaps with a port) is one
    /// this server answers to.
    pub fn allows(&self, authority: &str) -> bool {
        let Some(name) = host_name(authority) else {
            return false;
        };
        if let Some(inner) = name.strip_prefix('[').and_then(|n| n.strip_suffix(']')) {
            return inner.parse::<Ipv6Addr>().is_ok();
        }
        name == "localhost"
            || name.parse::<Ipv4Addr>().is_ok()
            || name.ends_with(".ts.net")
            || name.ends_with(".local")
            || self.0.contains(&name)
    }

    /// `Host` (or, without one, the request's own authority) and every `X-Forwarded-Host`
    /// entry must be allowed. A request naming no host at all is refused.
    fn allows_request(&self, headers: &HeaderMap, authority: Option<&str>) -> bool {
        let host = match headers.get(HOST) {
            Some(value) => value.to_str().ok(),
            None => authority,
        };
        if !host.is_some_and(|host| self.allows(host)) {
            return false;
        }
        headers.get_all("x-forwarded-host").iter().all(|value| {
            value
                .to_str()
                .is_ok_and(|list| list.split(',').all(|entry| self.allows(entry.trim())))
        })
    }
}

/// The host part of an authority, lower-case and without a trailing dot or a port. A
/// bracketed IPv6 address keeps its brackets. Nothing for an empty or malformed value.
fn host_name(authority: &str) -> Option<String> {
    let authority = authority.trim().to_ascii_lowercase();
    let name = if authority.starts_with('[') {
        let end = authority.find(']')?;
        let rest = &authority[end + 1..];
        if !(rest.is_empty() || is_port(rest)) {
            return None;
        }
        authority[..=end].to_owned()
    } else {
        match authority.rsplit_once(':') {
            Some((name, port)) if is_port(&format!(":{port}")) => name.to_owned(),
            // A second colon outside brackets: an IPv6 address written wrongly.
            Some(_) => return None,
            None => authority,
        }
    };
    let name = name.trim_end_matches('.').to_owned();
    let valid = !name.is_empty()
        && name.bytes().all(|byte| {
            byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_' | b'[' | b']' | b':')
        });
    valid.then_some(name)
}

fn is_port(text: &str) -> bool {
    text.strip_prefix(':')
        .is_some_and(|port| !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()))
}

/// Refuses a request whose host is not allowed. Applied to the API and to the web app.
pub async fn refuse_unknown_hosts(
    State(allowed): State<AllowedHosts>,
    request: Request,
    next: Next,
) -> Response {
    let authority = request.uri().authority().map(|a| a.as_str().to_owned());
    if !allowed.allows_request(request.headers(), authority.as_deref()) {
        return forbidden("host_not_allowed").into_response();
    }
    next.run(request).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn built_in_names_and_addresses_are_allowed() {
        let allowed = AllowedHosts::default();
        for host in [
            "localhost",
            "localhost:5173",
            "LOCALHOST",
            "127.0.0.1",
            "127.0.0.1:4780",
            "192.168.1.20:4780",
            "[::1]",
            "[::1]:4780",
            "[fd7a:115c:a1e0::1]:443",
            "studio.example.ts.net",
            "Studio.Example.TS.NET.",
            "studio.example.ts.net:443",
            "macbook.local",
            "macbook.local:4780",
        ] {
            assert!(allowed.allows(host), "{host}");
        }
    }

    #[test]
    fn other_names_are_refused() {
        let allowed = AllowedHosts::default();
        for host in [
            "",
            ":4780",
            "evil.example",
            "evil.example:4780",
            "ts.net.evil.example",
            "evilts.net",
            "localhost.evil.example",
            "127.0.0.1.nip.io",
            "::1",
            "[not-an-address]",
            "[::1]x",
            "studio.example.ts.net:http",
            "a b.local",
        ] {
            assert!(!allowed.allows(host), "{host:?}");
        }
    }

    #[test]
    fn extra_names_come_from_the_setting() {
        let allowed = AllowedHosts::parse(" Studio.Home.Example , ,other.example:8080");
        assert!(allowed.allows("studio.home.example"));
        assert!(allowed.allows("studio.home.example:4780"));
        assert!(allowed.allows("other.example"));
        assert!(!allowed.allows("home.example"));
    }

    #[test]
    fn every_forwarded_host_must_be_allowed_too() {
        let allowed = AllowedHosts::default();
        let headers = |pairs: &[(&'static str, &'static str)]| {
            let mut map = HeaderMap::new();
            for (name, value) in pairs {
                map.append(*name, value.parse().unwrap());
            }
            map
        };
        assert!(allowed.allows_request(&headers(&[("host", "127.0.0.1:4780")]), None));
        assert!(allowed.allows_request(
            &headers(&[
                ("host", "127.0.0.1:4780"),
                ("x-forwarded-host", "studio.example.ts.net")
            ]),
            None
        ));
        assert!(!allowed.allows_request(
            &headers(&[
                ("host", "127.0.0.1:4780"),
                ("x-forwarded-host", "localhost, evil.example")
            ]),
            None
        ));
        assert!(!allowed.allows_request(
            &headers(&[
                ("host", "127.0.0.1"),
                ("x-forwarded-host", "localhost"),
                ("x-forwarded-host", "evil.example")
            ]),
            None
        ));
        // No host anywhere (HTTP/1.0): refused. An HTTP/2 authority stands in for `Host`.
        assert!(!allowed.allows_request(&headers(&[]), None));
        assert!(allowed.allows_request(&headers(&[]), Some("localhost:4780")));
        assert!(!allowed.allows_request(&headers(&[]), Some("evil.example")));
    }
}
