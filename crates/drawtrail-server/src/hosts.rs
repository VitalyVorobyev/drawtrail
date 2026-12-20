//! The names this server answers to (ADR 0007, ADR 0015).
//!
//! Every request, reads included, must name an allowed host in `Host` and in every entry of
//! `X-Forwarded-Host`; otherwise `403 { "code": "host_not_allowed" }`. This stops DNS
//! rebinding: a page at `http://evil.example:4780` whose name is pointed at `127.0.0.1` sends
//! an `Origin` that matches its `Host`, so the Origin rule alone would let it in, but its host
//! is not one of these.
//!
//! Allowed by default (loopback bind): `localhost`, loopback IP addresses (`127.0.0.0/8`,
//! `::1`), and the names explicitly listed in `DRAWTRAIL_ALLOWED_HOSTS` (for example a hostname
//! served through Cloudflare Tunnel, or a specific `<macname>.local`). Wildcard `*.local` names
//! are never allowed because mDNS can be spoofed on shared Wi-Fi networks. Non-loopback IP
//! addresses are allowed only when the server explicitly binds to a non-loopback address.

use std::{
    net::{Ipv4Addr, Ipv6Addr, SocketAddr},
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
pub struct AllowedHosts {
    extra: Arc<[String]>,
    allow_lan_ips: bool,
}

impl AllowedHosts {
    /// From the comma-separated `DRAWTRAIL_ALLOWED_HOSTS`. Empty entries are ignored; a port
    /// given with a name is dropped (ports are not checked). Non-loopback IP addresses are
    /// disallowed unless enabled with [`Self::with_lan_ips`].
    pub fn parse(list: &str) -> Self {
        Self {
            extra: list
                .split(',')
                .filter_map(|entry| host_name(entry.trim()))
                .collect(),
            allow_lan_ips: false,
        }
    }

    /// Whether non-loopback IP literals are allowed (used when `DRAWTRAIL_ADDR` is not loopback).
    pub fn with_lan_ips(mut self, allow: bool) -> Self {
        self.allow_lan_ips = allow;
        self
    }

    /// Whether `authority` (a `Host` value: a name or address, perhaps with a port) is one
    /// this server answers to.
    pub fn allows(&self, authority: &str) -> bool {
        let Some(name) = host_name(authority) else {
            return false;
        };
        if let Some(inner) = name.strip_prefix('[').and_then(|n| n.strip_suffix(']')) {
            return inner
                .parse::<Ipv6Addr>()
                .is_ok_and(|ip| ip.is_loopback() || self.allow_lan_ips);
        }
        if let Ok(ip) = name.parse::<Ipv4Addr>() {
            return ip.is_loopback() || self.allow_lan_ips;
        }
        name == "localhost" || self.extra.contains(&name)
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

/// True when `addr` (a `DRAWTRAIL_ADDR` listen address) names a loopback interface.
pub fn is_loopback_bind_addr(addr: &str) -> bool {
    if let Ok(sock) = addr.trim().parse::<SocketAddr>() {
        return sock.ip().is_loopback();
    }
    let Some(name) = host_name(addr) else {
        return false;
    };
    if let Some(inner) = name.strip_prefix('[').and_then(|n| n.strip_suffix(']')) {
        return inner.parse::<Ipv6Addr>().is_ok_and(|ip| ip.is_loopback());
    }
    name == "localhost" || name.parse::<Ipv4Addr>().is_ok_and(|ip| ip.is_loopback())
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
    fn built_in_loopback_names_and_addresses_are_allowed() {
        let allowed = AllowedHosts::default();
        for host in [
            "localhost",
            "localhost:5173",
            "LOCALHOST",
            "127.0.0.1",
            "127.0.0.1:4780",
            "127.0.0.2:4780",
            "[::1]",
            "[::1]:4780",
        ] {
            assert!(allowed.allows(host), "{host}");
        }
    }

    #[test]
    fn lan_ips_and_wildcard_local_are_refused_by_default() {
        let allowed = AllowedHosts::default();
        for host in [
            "",
            ":4780",
            "evil.example",
            "evil.example:4780",
            "studio.example.ts.net",
            "ts.net.evil.example",
            "evilts.net",
            "localhost.evil.example",
            "127.0.0.1.nip.io",
            "macbook.local",
            "macbook.local:4780",
            "evil.local",
            "192.168.1.20:4780",
            "[fd7a:115c:a1e0::1]:443",
            "::1",
            "[not-an-address]",
            "[::1]x",
            "drawtrail.example.dev:http",
            "a b.local",
        ] {
            assert!(!allowed.allows(host), "{host:?}");
        }
    }

    #[test]
    fn lan_ip_mode_allows_ips_but_not_unlisted_local_names() {
        let allowed = AllowedHosts::default().with_lan_ips(true);
        assert!(allowed.allows("192.168.1.20:4780"));
        assert!(allowed.allows("[fd7a:115c:a1e0::1]:443"));
        assert!(allowed.allows("127.0.0.1:4780"));
        assert!(!allowed.allows("evil.local"));
        assert!(!allowed.allows("macbook.local:4780"));
    }

    #[test]
    fn detects_loopback_bind_addresses() {
        for addr in ["127.0.0.1:4780", "[::1]:4780", "localhost:4780"] {
            assert!(is_loopback_bind_addr(addr), "{addr}");
        }
        for addr in ["0.0.0.0:4780", "[::]:4780", "192.168.1.20:4780", ""] {
            assert!(!is_loopback_bind_addr(addr), "{addr}");
        }
    }

    #[test]
    fn extra_names_come_from_the_setting() {
        let allowed =
            AllowedHosts::parse(" Drawtrail.Example.Dev , ,other.example:8080, macbook.local");
        assert!(allowed.allows("drawtrail.example.dev"));
        assert!(allowed.allows("drawtrail.example.dev:443"));
        assert!(allowed.allows("other.example"));
        assert!(allowed.allows("macbook.local:4780"));
        assert!(!allowed.allows("evil.local"));
        assert!(!allowed.allows("example.dev"));
        assert!(!allowed.allows("other.drawtrail.example.dev"));
    }

    #[test]
    fn every_forwarded_host_must_be_allowed_too() {
        let allowed = AllowedHosts::parse("drawtrail.example.dev");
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
                ("x-forwarded-host", "drawtrail.example.dev")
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
