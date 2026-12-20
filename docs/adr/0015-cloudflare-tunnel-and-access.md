# 0015 — Remote access through Cloudflare Tunnel and Cloudflare Access

- Status: Accepted (agreed by the family, 2026-12-19)
- Date: 2026-12-19
- Amends: 0007 (replaces Tailscale Serve with Cloudflare Tunnel and Cloudflare Access)

## Context

The family previously planned to use Tailscale Serve (ADR 0007) for HTTPS and private remote access. In practice, keeping a VPN client installed and always connected on every phone, iPad, and computer adds friction. The family already owns a Cloudflare account and the `vitavision.dev` domain, and wants to:

- Keep all originals, derivatives, and the SQLite database strictly local on the parent's MacBook.
- Reach DrawTrail over HTTPS at `https://drawtrail.vitavision.dev` without a VPN app on phones, iPads, or the Mac mini.
- Restrict access to a whitelist of family email addresses.

Alternatives considered:

- **Tailscale Serve (ADR 0007).** Strong end-to-end encryption (WireGuard) and no 100 MB body limit, but requires a VPN client on every device.
- **Router port forwarding + reverse proxy.** Exposes the home IP and requires managing port forwards, dynamic DNS, and certificates.
- **Cloud object storage (e.g. R2).** Violates the principle that originals stay on the family's own disk.

## Decision

- **Transport: remotely managed Cloudflare Tunnel (`cloudflared`).** `drawtrail-server` keeps listening on loopback only (`127.0.0.1:4780`). A `cloudflared` LaunchDaemon on the MacBook makes an outbound encrypted tunnel to Cloudflare and forwards `https://drawtrail.vitavision.dev` to `http://127.0.0.1:4780`. No router ports are opened.
- **Authentication: Cloudflare Access (Self-Hosted application).**
  - A reusable **Allow** policy permits only the family's email addresses via Cloudflare's built-in One-Time PIN (email OTP), with a 1-month session duration.
  - Non-browser clients that cannot complete email OTP (the Mac mini read-only replica and the iPhone Share Shortcut) may authenticate with a Cloudflare Access **Service Token** (`CF-Access-Client-Id` / `CF-Access-Client-Secret`) bound to a reusable **Service Auth** policy.
  - The server relies on loopback binding plus Cloudflare Access at the edge, and optionally (recommended for any tunnel deployment) verifies `Cf-Access-Jwt-Assertion` RS256 signatures server-side using `DRAWTRAIL_CF_ACCESS_TEAM` and `DRAWTRAIL_CF_ACCESS_AUD` so a misconfigured Access policy fails closed with `401 auth_required`.
- **Storage remains local.** All media endpoints send `Cache-Control: private, ...`, and all other `/api/*` endpoints default to `Cache-Control: private, no-store`, so Cloudflare's CDN does not cache drawings or metadata. Original bytes and SQLite live solely in `~/DrawTrail/library/` (mode `700`) on the MacBook.
- **Host allow-list.** Built-in `*.ts.net` and wildcard `*.local` allowances are removed from `hosts.rs` (mDNS can be spoofed on shared Wi-Fi networks). By default (loopback bind), only `localhost`, loopback IP addresses, and hostnames explicitly listed in `DRAWTRAIL_ALLOWED_HOSTS` (for example `drawtrail.vitavision.dev` or a specific `<macname>.local`) are accepted. Non-loopback IP literals are allowed only when `DRAWTRAIL_ADDR` itself is non-loopback.
- **Replica service token.** `DRAWTRAIL_CF_ACCESS_CLIENT_ID` and `DRAWTRAIL_CF_ACCESS_CLIENT_SECRET` are optional settings validated as a pair and require an `https://` `DRAWTRAIL_PRIMARY_URL` (so credentials never travel over plain HTTP outside loopback tests). The secret is redacted from debug output and marked sensitive on the HTTP header. The replica client disables automatic redirect following (`Policy::none()`) so credentials are never forwarded off-origin (for example to an Access login page).
- **Web app and PWA compatibility:**
  - The service worker always routes `/cdn-cgi` and `/cdn-cgi/*` to the network so Cloudflare Access login, callback (`/cdn-cgi/access/authorized`), and logout navigations are never intercepted by the cached app shell.
  - `<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials" />` sends the `CF_Authorization` cookie when fetching the web app manifest.
  - API and upload requests (and health probes) include `X-Requested-With: XMLHttpRequest` so Cloudflare Access returns HTTP `401` instead of a CORS-failing `302` redirect on expired sessions.
  - HTTP `530` (Cloudflare Tunnel disconnected / MacBook asleep) is treated as unreachable, keeping queued uploads safely in the device's outbox.
  - HTTP `401` pauses outgoing uploads without marking them permanently failed, and shows a calm "Sign in again" banner linking to `/cdn-cgi/access/login`.

## Consequences

- No VPN app is needed on family phones, iPads, or the Mac mini; each device just signs in once per month with an allowlisted email and OTP code.
- **Privacy trade-off:** Unlike Tailscale's WireGuard mesh, TLS terminates at Cloudflare's edge. Drawing bytes pass through Cloudflare's edge proxies in transit (never stored in R2/KV or cached by CDN because of `Cache-Control: private`). The family explicitly agreed to this trade-off on 2026-12-19.
- **100 MB upload limit:** Cloudflare's Free and Pro plans reject single HTTP request bodies above 100 MB (`413 Payload Too Large`). Phone photos fit easily; larger native project files or long time-lapses must be uploaded directly on the MacBook via `http://127.0.0.1:4780` (which retains the 512 MB limit).
- **Internet required for the public hostname:** Even on home Wi-Fi, `https://drawtrail.vitavision.dev` routes through Cloudflare. On the MacBook itself, `http://127.0.0.1:4780` keeps working offline.
- **Role swaps keep the same URL:** Promoting the Mac mini to primary only requires moving/re-pointing the Cloudflare Tunnel origin; phones keep their installed app and URL.
- **Profiles and PINs stay unchanged (ADR 0007):** Cloudflare Access controls who may reach the studio; DrawTrail profiles still separate the artist's voice from parents' words, and adult PINs still guard destructive actions.

## Per-email and scoped token access

When `DRAWTRAIL_WRITER_EMAILS`, `DRAWTRAIL_WRITER_SERVICE_TOKENS`, or `DRAWTRAIL_UPLOAD_SERVICE_TOKENS` is set on a primary server, DrawTrail enforces strict role-based access:

- **Identity verification:** When `DRAWTRAIL_CF_ACCESS_TEAM` and `DRAWTRAIL_CF_ACCESS_AUD` are configured, every non-loopback request (API and web app) must carry a valid RS256 `Cf-Access-Jwt-Assertion` signed by the team's cached JWKS (`https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`), matching `iss`, `aud`, `exp`, and `nbf`; otherwise it is refused with `401 { "code": "auth_required" }`. Claims (`email` / `common_name`) override raw headers. Without JWT verification, duplicate `Cf-Access-Authenticated-User-Email` or `Cf-Access-Client-Id` headers degrade to read-only, and email always takes precedence over client ID so a read-only visitor cannot inject a forged service-token header.
- **Direct loopback:** Allowed as a writer only when the TCP peer address (`ConnectInfo`) is loopback, `Host` (and any `X-Forwarded-Host`) is loopback, and no Cloudflare proxy or identity headers (`cf-ray`, `cf-connecting-ip`, `cf-access-jwt-assertion`, `cf-access-authenticated-user-email`, `cf-access-client-id`) are present.
- **Writers (`DRAWTRAIL_WRITER_EMAILS`, `DRAWTRAIL_WRITER_SERVICE_TOKENS`):** full access to the primary API.
- **Upload-only service tokens (`DRAWTRAIL_UPLOAD_SERVICE_TOKENS`):** intended for the iPhone Share Shortcut. Limited strictly to `GET /api/health`, `GET /api/library`, `POST /api/artworks`, and `POST /api/artworks/{id}/pages`; everything else returns `403 { "code": "read_only_access" }`.
- **Replica service tokens (`DRAWTRAIL_REPLICA_SERVICE_TOKENS`):** intended for the Mac mini replica. Limited strictly to read methods on `/api/health`, `/api/library`, `/api/sync/revision`, `/api/sync/snapshot`, `/api/sync/originals`, and `/api/media/{sha256}/original`; arbitrary non-empty `Cf-Access-Client-Id` headers are never trusted for `/api/sync/*`.
- **Read-only visitors (everyone else):** every non-read HTTP method (`POST`, `PUT`, `PATCH`, `DELETE`), plus `/api/export`, `/api/trash`, and `/api/sync/*`, returns `403 { "code": "read_only_access" }`. Trashed artworks, their comments/revisions, and trashed-only media return `404`. `GET /api/media/{sha256}/original` returns `403 { "code": "read_only_access" }` for raw image originals (protecting EXIF/GPS metadata) and `native_source` project files while keeping live `audio` stories, `timelapse` videos, and EXIF-stripped `/thumb` and `/preview` derivatives accessible.
- **UI behaviour:** `GET /api/library` reports `can_write` (with `Cache-Control: private, no-store` and `Vary: Cf-Access-Authenticated-User-Email, Cf-Access-Client-Id, Cf-Access-Jwt-Assertion`). For read-only visitors on the primary (`role === "primary"` and `can_write === false`), the app skips the "Who's here?" screen, shows no banner, hides all add/edit/select/favourite/profile/trash/raw-original/project-file controls, and redirects `/trash` and `/setup` back to the wall.
