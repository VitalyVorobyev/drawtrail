# DrawTrail

**Every drawing tells a story.**

DrawTrail is a young artist's studio and lore book, backed by a private family archive. It keeps photographed paper drawings and digital artwork, the artist's own stories about them, the characters and worlds that run through them, and the exhibitions he curates.

It runs on one computer at home. No account, no cloud, no internet needed.

The first and only customer is the developer's own family. Working name; not legally cleared.

## Status

Milestones M0 and M1 in progress. The server works: library directory and database, content-addressed media store, thumbnails and previews, and the JSON API of the Studio (details, pages, corrections, favourites, tags, stories, comments, trash, profiles). It serves the built web app. The web app has its own look (light and dark), a profile picker, the Studio wall (a virtualised grid of every work), import by drag-and-drop or file picker, and a full-screen viewer with zoom, pan and previous / next. Worlds and Exhibitions are empty states; titles, dates and the rest of the Studio API have no UI yet. Next: [docs/BACKLOG.md](docs/BACKLOG.md).

## Documents

| Document | Contents |
|---|---|
| [docs/PRODUCT.md](docs/PRODUCT.md) | What it is, for whom, principles, scope |
| [docs/CONCEPT_REVIEW.md](docs/CONCEPT_REVIEW.md) | Critique of the first concept, existing analogs, what changed |
| [docs/DOMAIN_MODEL.md](docs/DOMAIN_MODEL.md) | Entities and invariants |
| [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md) | How the parts fit: server, storage, capture, backup, testing |
| [docs/ROADMAP.md](docs/ROADMAP.md) | Milestones and their "done when" |
| [docs/BACKLOG.md](docs/BACKLOG.md) | Tickets, spikes, open questions |
| [docs/adr/](docs/adr/README.md) | Decision records |
| [AGENTS.md](AGENTS.md) | Rules for anyone, human or agent, changing this repository |

## Layout

```
apps/web                  React web app
  src/styles/tokens.css   design tokens: the only file with raw colours
  src/messages.ts         every user-facing string (ADR 0011)
  src/api                 typed fetch wrapper, queries, generated contract
  src/ui                  own primitives: Button, Sheet, Toaster, EmptyState
  src/shell, src/profile  app frame and navigation; who is acting
  src/studio              the wall and import
  src/viewer              full-screen detail view
crates/drawtrail-server   Rust server: API, media store, serves the web app
tools/api-types           isolated toolchain that generates TypeScript types from the API (ADR 0006)
docs/                     product, design, decisions, backlog
```

## Requirements

- [Bun](https://bun.sh) 1.4.2
- Rust 1.100 (selected by `rust-toolchain.toml`)

## Setup and commands

```bash
bun install
```

| Task | Command |
|---|---|
| Run the server (port 4780, library in `./library`) | `cargo run -p drawtrail-server` |
| Build the web app and run the server that serves it (open `http://127.0.0.1:4780`) | `bun run build && cargo run --release -p drawtrail-server` |
| Run the web app with hot reload on port 5173 (proxies `/api` to the server; start the server first) | `bun run dev` |
| All web checks: lint, format, types, tests, build | `bun run check` |
| Individual web checks | `bun run lint` · `bun run format:check` · `bun run typecheck` · `bun run test` · `bun run build` |
| Apply formatting | `bun run format` · `cargo fmt` |
| All server checks | `cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test` |
| Print the OpenAPI document | `cargo run -p drawtrail-server -- openapi` |
| Regenerate the committed API contract (`apps/web/src/api/generated/`) after changing API types | `bun run api:generate` |

Health check: `curl http://127.0.0.1:4780/api/health`.

On first start the server creates the library directory (`drawtrail.sqlite`, `originals/`, `derived/`, `staging/`) and one default profile. Try it with any image:

```bash
artist=$(curl -s http://127.0.0.1:4780/api/profiles | sed -E 's/.*"id":"([^"]+)".*/\1/')
curl -F "artist_id=$artist" -F "file=@picture.png" http://127.0.0.1:4780/api/artworks
curl http://127.0.0.1:4780/api/artworks
```

### API

All under `/api`. Errors are `{ "code": "...", "field": "..." }`. The full contract is [apps/web/src/api/generated/openapi.json](apps/web/src/api/generated/openapi.json).

| Endpoint | Purpose |
|---|---|
| `GET /health` | Liveness and version |
| `GET /library` | Library ID, name and role |
| `GET /profiles` · `POST /profiles` · `PATCH /profiles/{id}` | List, add and edit profiles (name, kind, birth date) |
| `PUT /profiles/{id}/pin` · `POST /profiles/{id}/verify-pin` | Set, change or remove an adult's PIN (4 to 8 digits); check one. Only `has_pin` is ever returned |
| `GET /artworks?cursor=&limit=&artist=&sort=&favorite=&tag=` | The wall, without the trash. `sort=imported` (default, newest import first) or `created` (latest creation date first, unknown dates last as their own group). Each work has its cover: hash, pixel size, thumbnail URL |
| `GET /artworks/{id}` | One work with pages, assets, tags, story, comments and `duplicate_of` |
| `POST /artworks` | Multipart `file` + `artist_id` (+ `origin`): a new one-page work. Up to 512 MB, streamed to disk |
| `PATCH /artworks/{id}` | Title, creation date and precision, medium, state, origin, artist, cover page, where the paper is and its size |
| `DELETE /artworks/{id}` · `POST /artworks/{id}/restore` | Move to the trash; take back out |
| `POST /artworks/{id}/pages` · `PUT /artworks/{id}/pages/order` | Add a page (multipart `file`, `label`); reorder all pages |
| `PATCH /pages/{id}` · `DELETE /pages/{id}` | Page label; remove a page (not the last one) |
| `PUT /pages/{id}/correction` · `DELETE …` | Set or reset the correction recipe: four corners and quarter turns |
| `GET /pages/{id}/thumb` · `/preview` | The page as shown: corrected when it has a recipe |
| `POST /artworks/{id}/assets` · `DELETE /assets/{id}` | Attach a file (multipart `role` = `native_source`, `timelapse` or `audio`, + `file`); take it off |
| `PUT /artworks/{id}/favorite` · `DELETE …` | The acting profile's favourite |
| `PUT /artworks/{id}/tags` · `GET /tags` | Set a work's tags by label; all tags with counts |
| `PUT /artworks/{id}/story` · `GET /artworks/{id}/story/revisions` | The artist's story (text and/or a recording); its earlier versions |
| `GET /artworks/{id}/comments` · `POST …` · `DELETE /comments/{id}` | Comments by any profile; the author deletes their own |
| `GET /trash` · `POST /trash/empty` | Works in the trash; empty it (adult profile, with its PIN if it has one) |
| `GET /media/{sha256}/original` | The imported bytes, with range support |
| `GET /media/{sha256}/thumb` · `/preview` | JPEG derivatives (about 400 px and 2000 px), made on demand |

The acting profile is the `X-Drawtrail-Profile` request header (a profile ID); without it the first profile acts. It decides whose favourites are shown and who is recorded as author; it is not a security mechanism.

Use the URLs the API returns rather than building them. A page's and a cover's `thumbnail_url` and `preview_url` show the corrected picture when the page has a recipe, and change whenever the recipe changes, so they can be cached forever; an asset's URLs and `/original` always show the image as imported.

Emptying the trash deletes the works in it for good. A file leaves the disk only when no other artwork uses the same bytes.

HEIC thumbnails and previews need macOS (the server uses `/usr/bin/sips`); elsewhere HEIC files are stored and served but have no derivatives. See ADR 0003.

Settings (environment variables):

| Variable | Default | Meaning |
|---|---|---|
| `DRAWTRAIL_LIBRARY` | `./library` | Library directory: database and media. Created if missing. The default is git-ignored; keep a real library outside the repository |
| `DRAWTRAIL_ADDR` | `127.0.0.1:4780` | Address the server listens on |
| `DRAWTRAIL_WEB_DIR` | `apps/web/dist` if it exists | Directory with the built web app (`bun run build`). Served at `/` with `index.html` for the app's own routes. Without it the server is the API only |
| `DRAWTRAIL_SERVER` | `http://127.0.0.1:4780` | Where the dev web server proxies `/api` |

## Privacy

Real drawings, names, voices and library data never go into this repository. Tests use generated images.
