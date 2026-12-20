# Architecture decision records

One file per decision. A decision is changed by a new record that names the one it replaces, not by editing history.

Format: title, then `Status` (Proposed / Accepted / Superseded by NNNN) and `Date`, then Context, Decision, Consequences.

| # | Decision | Status |
|---|---|---|
| [0001](0001-self-hosted-home-server.md) | Self-hosted home server with a web client | Accepted |
| [0002](0002-rust-axum-sqlite.md) | Rust, Axum and SQLite in one binary | Accepted |
| [0003](0003-content-addressed-media-store.md) | Immutable content-addressed originals, derivatives as cache | Accepted |
| [0004](0004-frontend-toolchain.md) | Frontend toolchain | Accepted |
| [0005](0005-lab-ui-reuse.md) | What is reused from lab-ui | Accepted |
| [0006](0006-api-contract-from-rust.md) | API contract generated from Rust types | Accepted |
| [0007](0007-profiles-and-secure-context.md) | Profiles without accounts; HTTPS through Tailscale (amended by 0015) | Accepted |
| [0008](0008-portable-backup.md) | Portable export, backup and restore drill | Accepted |
| [0009](0009-provenance-and-dates.md) | Provenance and approximate dates | Accepted |
| [0010](0010-engagement-and-ai-policy.md) | Engagement and AI policy | Accepted |
| [0011](0011-message-catalogue.md) | User-facing strings in a message catalogue | Accepted |
| [0012](0012-read-only-replica.md) | A read-only replica on a second machine | Accepted |
| [0013](0013-installable-web-app.md) | An installable web app with a hand-written service worker | Accepted |
| [0014](0014-macbook-primary-and-device-queue.md) | The parent's MacBook is the primary; pictures queue on the device | Accepted |
| [0015](0015-cloudflare-tunnel-and-access.md) | Remote access through Cloudflare Tunnel and Cloudflare Access | Accepted |
| [0016](0016-google-photos-picker-import.md) | Google Photos import via the Photos Picker API | Accepted |
