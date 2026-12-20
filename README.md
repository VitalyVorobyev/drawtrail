# DrawTrail

**Every drawing tells a story.**

DrawTrail is a young artist's studio, backed by a private family archive. It keeps photographed paper drawings and digital artwork, the artist's own stories about them, and the tags the family sorts them with.

All drawings and the database stay strictly local on the parent's MacBook. The family's other devices reach it over HTTPS at `https://drawtrail.vitavision.dev` through a Cloudflare Tunnel protected by a Cloudflare Access email allowlist ([ADR 0015](docs/adr/0015-cloudflare-tunnel-and-access.md)). No VPN app, no cloud storage.

The first and only customer is the developer's own family. Working name; not legally cleared.

## Run on your MacBook

Requirements: [Bun](https://bun.sh) 1.4.2 and Rust 1.100 (selected automatically by `rust-toolchain.toml`).

### Option 1: Try it now (stops on `Ctrl+C`)

```bash
bun install
bun run start
```

Open `http://127.0.0.1:4780`. Test data is stored in `./library` (git-ignored).

### Option 2: Install as a background service (daily use)

```bash
scripts/install.sh --allowed-hosts drawtrail.vitavision.dev
```

This builds the server and web app, stores your library safely outside the repo at `~/DrawTrail/library`, starts DrawTrail automatically at login, and waits until `http://127.0.0.1:4780/api/health` responds. To expose it safely to the family's phones and Mac mini via Cloudflare Tunnel + email allowlist, follow [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#2-one-address-for-every-device-cloudflare-tunnel--access).

To update later: `scripts/update.sh`.

## Status

Milestones M0 and M1 in progress. The server works: library directory and database, content-addressed media store, thumbnails and previews, and the JSON API of the Studio (details, pages, corrections, favourites, tags, stories, comments, trash, profiles). It exports and restores the library, checks its integrity, runs as a read-only replica of another server, and installs as a service on a Mac ([docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)). It serves the built web app.

The web app is the Studio: the wall (a virtualised grid of every work) with sorting by date added or date made and filters for favourites, artist, any number of tags at once and "without tags", all kept in the address; capture from a phone's camera with a quick review; import of files and folders with duplicates flagged; and a page for each work with the drawing on a zoomable stage and, beside it, title, approximate date, medium, state, tags, the artist's story in words or as a recording, comments, pages, and the project file and time-lapse. Photos are straightened and cropped with four corners; the original is kept. There is a trash with undo, profiles with an optional PIN for grown-ups, a light and a dark look, and, on a read-only copy, a banner with the state of the copy and no way to change anything.

Tags are the family's way of grouping, flat and free-form. Drawings are selected on the wall (a Select button, a long press, Shift for a range) and tagged together in a sheet that shows each tag as on all, on some or on none of them; the selection can also go to the trash, with undo. The wall can be grouped by tag, a section per tag under a heading that stays in sight. A Tags page shows every tag as a card with its cover, colour and number of drawings, opens the wall narrowed to a tag, and is where a tag is renamed, coloured, given a cover, merged into another or deleted (the drawings always stay).

The app is the Studio with its tags for now: Worlds and Exhibitions are on hold, to be designed from real use ([docs/PRODUCT.md](docs/PRODUCT.md)), and any other address leads back to the wall.

The app installs on a phone or tablet from the browser ([ADR 0013](docs/adr/0013-installable-web-app.md)): a home-screen icon, its own window, a "Photograph" shortcut, and on Android "Share → DrawTrail" from the gallery. A service worker keeps the app's own files on the device, so it opens at once and says so itself when the home server is out of reach; it never stores the library, and a new version announces itself with a Reload button. Cloudflare Access paths (`/cdn-cgi/*`) always bypass the service worker, and expired sessions show a "Sign in" banner without losing queued uploads ([ADR 0015](docs/adr/0015-cloudflare-tunnel-and-access.md)).

Adding pictures does not need the home computer to be awake ([ADR 0014](docs/adr/0014-macbook-primary-and-device-queue.md)). Every photo, picked file, shared picture and added page goes into an outbox on the device (IndexedDB) before anything is sent, and leaves it only when the studio has it. One engine sends them a few at a time, the pages of a work in order, tries again by itself when the studio answers again (including after Cloudflare's `530` when the MacBook is asleep), and keeps what the studio refused in a list until it is retried or removed. Works and pages are sent with `on_duplicate=skip`, so a picture sent twice (its answer lost) is not added twice. A device that has been set up once opens from its own copy of the profiles while the studio is asleep, so the camera works then too; a quiet "3 waiting to be sent" in the shell opens the list. "Set up this device" (in the profile menu) chooses whose drawings the device adds (the camera, the import and shares alike), explains installing it, and gives the iPhone and iPad a Shortcut for sharing photos from the gallery straight to the studio. The live app and the copy on the Mac mini link to each other.

The plan ([ADR 0014](docs/adr/0014-macbook-primary-and-device-queue.md), [ADR 0015](docs/adr/0015-cloudflare-tunnel-and-access.md)): the parent's MacBook is the primary, the Mac mini edits through it as an installed desktop app and keeps a read-only copy, and the phones use the installed app. Next, in this order ([docs/BACKLOG.md](docs/BACKLOG.md)): the first installation on the MacBook; the queue's storage on iOS; the phones checklist; the Mac mini.

Recording in the page, the camera, the long press and the other touch gestures, and everything about the installed app (Android Chrome, iOS Safari, the share sheet, Cloudflare Tunnel + Access) have been tried in desktop browsers only (touch emulated), not yet on the family's phones and iPad: [first run on each device](docs/DEPLOYMENT.md#first-run-on-each-device). Next: [docs/BACKLOG.md](docs/BACKLOG.md).

## Documents

| Document | Contents |
|---|---|
| [docs/PRODUCT.md](docs/PRODUCT.md) | What it is, for whom, principles, scope |
| [docs/DOMAIN_MODEL.md](docs/DOMAIN_MODEL.md) | Entities and invariants |
| [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md) | How the parts fit: server, storage, capture, backup, testing |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Installing on the MacBook (primary) and the Mac mini (live app and copy), Cloudflare Tunnel + Access, the app and the Shortcut on the phones, updating, swapping roles, export and restore |
| [docs/BACKLOG.md](docs/BACKLOG.md) | Milestones, tickets in order of work, spikes, open questions |
| [docs/adr/](docs/adr/README.md) | Decision records |
| [AGENTS.md](AGENTS.md) | Rules for anyone, human or agent, changing this repository |

## Layout

```
apps/web                  React web app
  public/                 manifest and icons of the installable app (icons drawn by scripts/make-icons.mjs)
  src/sw, src/pwa         service worker; install hint, shared pictures, "can't reach the studio", Access sign-in, updates (ADR 0013, 0015)
  src/outbox              pictures waiting on the device (IndexedDB) and the one upload engine that sends them
  src/styles/tokens.css   design tokens: the only file with raw colours
  src/messages.ts         every user-facing string (ADR 0011)
  src/api                 typed fetch wrapper, queries, generated contract
  src/ui                  own primitives: Button, Banner, Sheet, RestingSheet (peek and expanded), Toaster, EmptyState, fields
  src/shell, src/profile  app frame, navigation, replica banner (a Banner), "Set up this device"; who is acting, PINs, the device's artist
  src/studio              the wall, its filters and select mode, capture, import, trash
  src/tags                the Tags page, the bulk tag sheet, managing a tag
  src/viewer              the artwork page, loaded on first use: the stage, wall stepping, the work's frame
  src/artwork             what sits beside the drawing: the essentials (title, date, tags, favourite) and "More about this drawing" (story, comments, pages, files)
  src/correction          straighten and crop: the four-corner editor, loaded on first use
crates/drawtrail-server   Rust server: API, media store, serves the web app
scripts/                  install, update and uninstall as a macOS service (docs/DEPLOYMENT.md)
tools/api-types           isolated toolchain that generates TypeScript types from the API (ADR 0006)
docs/                     product, design, decisions, backlog
```

## Commands reference

### Development

| Task | Command |
|---|---|
| Install JS dependencies | `bun install` |
| Build web app + run release server on `http://127.0.0.1:4780` | `bun run start` |
| Run the server only (port 4780, library in `./library`) | `cargo run -p drawtrail-server` |
| Run the web app with hot reload on port 5173 (proxies `/api` to the server; start the server first. No service worker here) | `bun run dev` |
| Redraw app icons in `apps/web/public/` after changing icon or colour tokens | `bun apps/web/scripts/make-icons.mjs` |
| Regenerate committed API contract (`apps/web/src/api/generated/`) after changing API types | `bun run api:generate` |
| Print the OpenAPI document | `cargo run -p drawtrail-server -- openapi` |

### Checks & formatting

| Task | Command |
|---|---|
| All web checks (lint, format, types, tests, build) | `bun run check` |
| Individual web checks | `bun run lint` · `bun run format:check` · `bun run typecheck` · `bun run test` · `bun run build` |
| Apply formatting | `bun run format` · `cargo fmt` |
| All server checks | `cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test` |
| Check the shell scripts | `shellcheck -x scripts/*.sh` |

### Library export, restore & checks

| Task | Command |
|---|---|
| Export the library to a ZIP or a directory | `cargo run -p drawtrail-server -- export --out backup.zip` |
| Restore an export as the library (target must not exist yet) | `DRAWTRAIL_LIBRARY=./restored cargo run -p drawtrail-server -- restore --from backup.zip` |
| Check the library: database, every original re-hashed, orphans | `cargo run -p drawtrail-server -- verify` |
| Copy the database consistently to one file | `cargo run -p drawtrail-server -- snapshot --out copy.sqlite` |
| Fill capture metadata and unknown artwork dates from EXIF in originals | `cargo run -p drawtrail-server -- backfill-dates` |

### Service management (macOS LaunchAgent)

| Task | Command |
|---|---|
| Install as a service on this Mac (primary, or `--role replica --primary-url URL`) | `scripts/install.sh --allowed-hosts drawtrail.vitavision.dev` |
| Update an installation: pull, build, snapshot, install, restart, roll back on failure | `scripts/update.sh` |
| Update another Mac over SSH | `scripts/remote-update.sh <ssh-host> [repo-path]` |
| Remove the service and its files (never the library) | `scripts/uninstall.sh` |

Health check: `curl http://127.0.0.1:4780/api/health`.

On first start the server creates the library directory (`drawtrail.sqlite`, `originals/`, `derived/`, `staging/`) and one default profile. Try it with any image:

```bash
artist=$(curl -s http://127.0.0.1:4780/api/profiles | sed -E 's/.*"id":"([^"]+)".*/\1/')
curl -F "artist_id=$artist" -F "file=@picture.png" http://127.0.0.1:4780/api/artworks
curl http://127.0.0.1:4780/api/artworks
```

### API

All under `/api`. Errors are `{ "code": "...", "field": "..." }`. The full contract is [apps/web/src/api/generated/openapi.json](apps/web/src/api/generated/openapi.json).

Every request, reads and the web app included, must name a host the server answers to in `Host` and in every `X-Forwarded-Host` entry: `localhost`, a loopback IP address (or LAN IPs when bound to a non-loopback `DRAWTRAIL_ADDR`), or one listed in `DRAWTRAIL_ALLOWED_HOSTS` (wildcard `*.local` is refused). Otherwise `403 { "code": "host_not_allowed" }`; this stops DNS rebinding. A request that changes something (any method but GET, HEAD and OPTIONS) and carries an `Origin` header is refused with `403 { "code": "foreign_origin" }` unless that origin's host and port are the request's `Host` or `X-Forwarded-Host`: a page of another site cannot post through the family's browser. Requests without `Origin` (curl, the iOS Shortcut, a replica) are not affected. See [ADR 0007](docs/adr/0007-profiles-and-secure-context.md) and [ADR 0015](docs/adr/0015-cloudflare-tunnel-and-access.md).

| Endpoint | Purpose |
|---|---|
| `GET /health` | Liveness and version |
| `GET /library` | Library ID, name and `role` (`primary` or `replica`); for a replica also `replica`: its primary, last pull, outcome and counts |
| `GET /profiles` · `POST /profiles` · `PATCH /profiles/{id}` | List, add and edit profiles (name, kind, birth date) |
| `PUT /profiles/{id}/pin` · `POST /profiles/{id}/verify-pin` | Set, change or remove an adult's PIN (4 to 8 digits); check one. Only `has_pin` is ever returned |
| `GET /artworks?cursor=&limit=&artist=&sort=&favorite=&tag=&untagged=&group=` | The wall, without the trash. `sort=imported` (default, newest import first) or `created` (latest creation date first, unknown dates last as their own group). `tag` may repeat: a work must carry every tag named (labels, any case); `untagged=true` gives the works without tags. `group=tag` returns a row per tag and work, tag after tag by label and the works without tags last, each row with its `group_tag`; filters, sort and the cursor work as usual. Each work has its cover (hash, pixel size, thumbnail URL) and its `tag_ids` |
| `GET /artworks/{id}` | One work with pages, assets, tags, story, comments and `duplicate_of` |
| `POST /artworks` | Multipart `file` + `artist_id` (+ `origin`, + `on_duplicate`): a new one-page work, `201`. Up to 512 MB locally (100 MB through Cloudflare Free), streamed to disk. With `on_duplicate=skip`, when the artist already has a work outside the trash with exactly these bytes as a page image (`original` or, for a digital work, `render`), nothing is created and that work (the oldest) is answered with `200`: an upload that is retried makes one work. Absent or `keep`: a new work regardless |
| `PATCH /artworks/{id}` | Title, creation date and precision, medium, state, origin, artist, cover page, where the paper is and its size |
| `DELETE /artworks/{id}` · `POST /artworks/{id}/restore` | Move to the trash; take back out |
| `POST /artworks/{id}/pages` · `PUT /artworks/{id}/pages/order` | Add a page (multipart `file`, `label`, + `on_duplicate`), `201`; reorder all pages. With `on_duplicate=skip`, when a page of this work already has exactly these bytes as its image, nothing is added and the work is answered with `200`: a page that is retried is added once |
| `PATCH /pages/{id}` · `DELETE /pages/{id}` | Page label; remove a page (not the last one) |
| `PUT /pages/{id}/correction` · `DELETE …` | Set or reset the correction recipe: four corners, quarter turns and optional RGB/R/G/B tone curves |
| `GET /pages/{id}/thumb` · `/preview` | The page as shown: corrected when it has a recipe |
| `POST /artworks/{id}/assets` · `DELETE /assets/{id}` | Attach a file (multipart `role` = `native_source`, `timelapse` or `audio`, + `file`); take it off |
| `PUT /artworks/{id}/favorite` · `DELETE …` | The acting profile's favourite |
| `PUT /artworks/{id}/tags` | Set a work's tags by label. Tags are created as needed |
| `GET /tags` | Every tag, by label: ID, label, `color`, `artwork_count` (trash not counted), the chosen `cover_artwork_id`, the `cover` shown (the chosen one, else the newest tagged work: thumbnail URL and pixel size) and `last_tagged_at`. A tag no work carries stays listed until it is deleted |
| `POST /tags/bulk` | `{ artwork_ids, add, remove }`: put labels on and take labels off up to 1000 works in one transaction. Answers which were `tagged`, `skipped_trashed` or `not_found`. `409 too_many_tags` changes nothing |
| `PATCH /tags/{id}` | Rename (`409 tag_exists` when another tag has the label in any case), `color` (one of `red`, `orange`, `yellow`, `green`, `teal`, `blue`, `violet`, `pink`, or null) and `cover_artwork_id` (a work outside the trash that carries the tag, or null) |
| `POST /tags/{id}/merge` · `DELETE /tags/{id}` | Merge into the tag `{ into }` (its works get that tag instead; this one goes away); delete a tag (it comes off every work; no work is deleted) |
| `PUT /artworks/{id}/story` · `GET /artworks/{id}/story/revisions` | The artist's story (text and/or a recording); its earlier versions |
| `GET /artworks/{id}/comments` · `POST …` · `DELETE /comments/{id}` | Comments by any profile; the author deletes their own |
| `GET /trash` · `POST /trash/empty` | Works in the trash; empty it (adult profile, with its PIN if it has one) |
| `GET /media/{sha256}/original` | The imported bytes, with range support |
| `GET /media/{sha256}/thumb` · `/preview` | JPEG derivatives (about 400 px and 2000 px), made on demand |
| `GET /export?profile=` | The whole library as a ZIP download: `manifest.json` and `originals/<sha256>`. Adult profile only (header, or `profile` for a plain link) |
| `GET /google-photos/status` · `POST /google-photos/auth/start` · `GET /google-photos/callback` · `POST /google-photos/disconnect` · `POST /google-photos/sessions` · `GET /google-photos/sessions/{id}` | Opt-in Google Photos Picker API integration (writer-only, in-memory OAuth tokens; [ADR 0016](docs/adr/0016-google-photos-picker-import.md)) |
| `GET /sync/revision` · `GET /sync/snapshot` · `GET /sync/originals?after=&limit=` | For a replica: an opaque `revision` that changes with every change to the library's rows; a consistent copy of the database, without PIN hashes; every original's hash and size, paged |
| `GET /sync/status` · `POST /sync/pull?wait=` | On a replica: state of the copy; pull now (`202`, or `200` with the outcome when `wait=true`). `409 not_a_replica` on a primary |

The acting profile is the `X-Drawtrail-Profile` request header (a profile ID); without it the first profile acts. It decides whose favourites are shown and who is recorded as author; it is not a security mechanism.

Use the URLs the API returns rather than building them. A page's and a cover's `thumbnail_url` and `preview_url` show the corrected picture when the page has a recipe, and change whenever the recipe changes, so they can be cached forever; an asset's URLs and `/original` always show the image as imported.

Emptying the trash deletes the works in it for good. A file leaves the disk only when no other artwork uses the same bytes.

The commands `export`, `restore`, `verify` and `snapshot` work on the library named by `DRAWTRAIL_LIBRARY`, print one JSON document and end with status 0 (fine), 1 (failed, or problems found) or 2 (wrong usage). `export`, `verify` and `snapshot` only read and can run next to a running server. `restore` checks every checksum and every reference first and creates nothing if anything is wrong; its report lists each problem by code. An export has no thumbnails and no PIN hashes. Format and rules: [ADR 0008](docs/adr/0008-portable-backup.md).

A replica (`DRAWTRAIL_ROLE=replica`) pulls from its primary at start and then on a timer: missing originals first, each verified by hash, then, when the primary's revision has changed since the last snapshot, a database snapshot that replaces its own in one transaction. A replica holds no PIN hashes. It answers every writing request with `409 { "code": "read_only_replica" }`. A failed pull leaves the previous copy in place. See [ADR 0012](docs/adr/0012-read-only-replica.md).

The server writes one line per API request to stderr: method, route pattern (never the path's IDs as sent, never the query string), status, milliseconds until the response starts and the request's `Content-Length`, refusals included. Health checks and pictures (`/media/…`, page thumbnails and previews) are not logged.

HEIC thumbnails and previews need macOS (the server uses `/usr/bin/sips`); elsewhere HEIC files are stored and served but have no derivatives or pixel size. The size is read at upload with `sips -g` and the file's `irot` turn, without converting the picture. See ADR 0003.

### Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `DRAWTRAIL_LIBRARY` | `./library` | Library directory: database and media. Created if missing. The default is git-ignored; keep a real library outside the repository |
| `DRAWTRAIL_ADDR` | `127.0.0.1:4780` | Address the server listens on. Loopback, with Cloudflare Tunnel in front; `0.0.0.0:4780` opens it to the home network over plain HTTP ([trade-off](docs/DEPLOYMENT.md#2-one-address-for-every-device-cloudflare-tunnel--access)) |
| `DRAWTRAIL_ROLE` | `primary` | `primary`, or `replica`: a read-only copy of another server's library |
| `DRAWTRAIL_PRIMARY_URL` | none | For a replica, required: the primary's address, `https://…` or `http://…` |
| `DRAWTRAIL_SYNC_INTERVAL_SECS` | `300` | For a replica: seconds between pulls |
| `DRAWTRAIL_CF_ACCESS_CLIENT_ID` | none | For a replica behind Cloudflare Access: service token Client ID (must be set with `DRAWTRAIL_CF_ACCESS_CLIENT_SECRET`, requires `https://` `DRAWTRAIL_PRIMARY_URL`) |
| `DRAWTRAIL_CF_ACCESS_CLIENT_SECRET` | none | For a replica behind Cloudflare Access: service token Client Secret (keep `config.env` mode 600) |
| `DRAWTRAIL_CF_ACCESS_TEAM` | none | Optional (recommended behind Cloudflare Access): Zero Trust team subdomain used to fetch JWKS and verify `Cf-Access-Jwt-Assertion` RS256 signatures (paired with `DRAWTRAIL_CF_ACCESS_AUD`) |
| `DRAWTRAIL_CF_ACCESS_AUD` | none | Optional: Cloudflare Access Application Audience (AUD) tag for server-side JWT verification |
| `DRAWTRAIL_WEB_DIR` | `apps/web/dist` if it exists | Directory with the built web app (`bun run build`). Served at `/` with `index.html` for the app's own routes; only `/assets/` is cached for good, the service worker, the manifest and the page are always asked for again. Without it the server is the API only |
| `DRAWTRAIL_ALLOWED_HOSTS` | none | Host names the server answers to besides `localhost` and loopback IPs (and LAN IPs when bound to a non-loopback address), comma-separated (for example `drawtrail.vitavision.dev` or a specific `<macname>.local`). Wildcard `*.local` is refused. Others get `403 host_not_allowed` |
| `DRAWTRAIL_WRITER_EMAILS` | none | Optional comma-separated Cloudflare Access emails allowed to add or edit drawings on a primary. When set, all other visitors are strictly read-only (`403 read_only_access`, no trashed items or raw image/`native_source` originals); direct loopback stays writable |
| `DRAWTRAIL_WRITER_SERVICE_TOKENS` | none | Optional comma-separated Cloudflare Access service token Client IDs with full write access |
| `DRAWTRAIL_UPLOAD_SERVICE_TOKENS` | none | Optional comma-separated Cloudflare Access service token Client IDs allowed only to upload (`POST /api/artworks`, `POST /api/artworks/{id}/pages`, e.g. an iOS Shortcut) |
| `DRAWTRAIL_REPLICA_SERVICE_TOKENS` | none | Optional comma-separated Cloudflare Access service token Client IDs allowed only to read `/api/sync/*` and `/api/media/{sha256}/original` (for the Mac mini replica) |
| `DRAWTRAIL_GOOGLE_CLIENT_ID` | none | Optional Google Cloud OAuth Client ID enabling the in-app Google Photos Picker API (must be paired with `DRAWTRAIL_GOOGLE_CLIENT_SECRET`; [ADR 0016](docs/adr/0016-google-photos-picker-import.md)) |
| `DRAWTRAIL_GOOGLE_CLIENT_SECRET` | none | Optional Google Cloud OAuth Client Secret (keep `config.env` mode 600) |
| `DRAWTRAIL_GOOGLE_REDIRECT_URI` | derived from host | Optional explicit OAuth callback URI override for Google Photos Picker |
| `DRAWTRAIL_SERVER` | `http://127.0.0.1:4780` | Where the dev web server proxies `/api` (it passes the browser's host on in `X-Forwarded-Host`, for the `Origin` check) |

The scripts read `DRAWTRAIL_PREFIX` (where the service is installed; default `~/Library/Application Support/DrawTrail`), `DRAWTRAIL_KEEP_BACKUPS` (database snapshots kept by `update.sh`; default 10) and `DRAWTRAIL_KEEP_VERSIONS` (default 3).

## Privacy

Real drawings, names, voices and library data never go into this repository. Tests use generated images.
