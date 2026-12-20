# 0016 — Google Photos import via the Photos Picker API

- Status: Accepted (agreed by the family, 2026-12-20)
- Date: 2026-12-20

## Context

DrawTrail's browser `<input type="file">` picker on iPhone only offers Apple's Photo Library and Files, so photos kept in Google Photos cannot be chosen directly there. Sharing from the Google Photos iOS app already works via the iOS Shortcut (`Share → Share to… → Add to DrawTrail`), which covers ad-hoc additions. For convenient multi-photo picking directly inside DrawTrail without manually downloading photos first, the family wants an optional Google Photos Picker integration.

## Decision

- **Strictly opt-in.** Google Photos Picker is disabled unless both `DRAWTRAIL_GOOGLE_CLIENT_ID` and `DRAWTRAIL_GOOGLE_CLIENT_SECRET` are set on a primary server (with optional `DRAWTRAIL_GOOGLE_REDIRECT_URI`). When unset, DrawTrail makes zero outbound requests to Google and hides the in-app Picker UI while keeping the iOS Shortcut guidance.
- **Minimal OAuth scope.** The integration requests only `https://www.googleapis.com/auth/photospicker.mediaitems.readonly`. Under Google's Photos Picker API, the server can read *only* the specific media items a writer taps inside that Picker session — never the whole Google Photos library.
- **Server-side OAuth and downloads.** OAuth token exchange, Picker session creation/polling, and full-resolution media downloads run inside `drawtrail-server` on the parent's MacBook. The web app's strict `Content-Security-Policy` (`connect-src 'self'`) stays unchanged.
- **Ephemeral in-memory tokens.** OAuth access and refresh tokens live strictly in server process memory (`tokio::sync::Mutex`) and are never written to SQLite, `export` archives, logs, or read-only replicas. Disconnecting clears them immediately; restarting the server also clears them.
- **Writer-only access.** All `/api/google-photos/*` endpoints require `CallerKind::Writer`. Read-only visitors, upload-only Shortcut tokens, and replica tokens are refused with `403 read_only_access`, and replicas remain strictly read-only.
- **SSRF and integrity safeguards.** Downloaded `baseUrl` values must use `https://` and a `*.googleusercontent.com` host (or `googleusercontent.com` itself) with no userinfo, redirects disabled (`Policy::none()`), and a hard `MAX_UPLOAD_BYTES` limit. Downloaded bytes stream directly into `staging/`, are hashed with SHA-256, sniffed by content, and committed into immutable `originals/` using `on_duplicate=skip` so re-picking the same photo creates no duplicate.
- **No drawings leave the library.** Nothing stored in DrawTrail (images, titles, stories, profiles, or metadata) is ever sent to Google.

## Consequences

- Enabling the in-app Picker requires a one-time, free Google Cloud project with the Photos Picker API enabled and an OAuth 2.0 Web Application client configured with the studio's `/api/google-photos/callback` redirect URI.
- Families who prefer zero external OAuth setup can continue using the iOS Share Sheet Shortcut from Google Photos (`Share → Share to… → Add to DrawTrail`) and Google Takeout folder import on desktop.
- Re-authenticating with Google is required after restarting `drawtrail-server`, trading minor convenience for avoiding long-lived third-party credentials on disk.
