# DrawTrail

**Every drawing tells a story.**

DrawTrail is a young artist's studio and lore book, backed by a private family archive. It keeps photographed paper drawings and digital artwork, the artist's own stories about them, the characters and worlds that run through them, and the exhibitions he curates.

It runs on one computer at home. No account, no cloud, no internet needed.

The first and only customer is the developer's own family. Working name; not legally cleared.

## Status

Milestone M0 in progress. The server core works: library directory and database, content-addressed media store, thumbnails and previews, and the JSON API. The web app is still a placeholder. Next: the rest of M0 in [docs/BACKLOG.md](docs/BACKLOG.md).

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
| Run the web app with hot reload (proxies `/api` to the server) | `bun run dev` |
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
| `GET /profiles` · `POST /profiles` | List and add profiles |
| `GET /artworks?cursor=&limit=&artist=` | Works, newest import first, without the trash; each with cover hash, pixel size and thumbnail URL |
| `GET /artworks/{id}` | One work with its pages and assets |
| `POST /artworks` | Multipart `file` + `artist_id` (+ `origin`): a new one-page work. Up to 512 MB, streamed to disk |
| `GET /media/{sha256}/original` | The imported bytes, with range support |
| `GET /media/{sha256}/thumb` · `/preview` | JPEG derivatives (about 400 px and 2000 px), made on demand |

The acting profile is the `X-Drawtrail-Profile` request header (a profile ID); without it the first profile acts.

HEIC thumbnails and previews need macOS (the server uses `/usr/bin/sips`); elsewhere HEIC files are stored and served but have no derivatives. See ADR 0003.

Settings (environment variables):

| Variable | Default | Meaning |
|---|---|---|
| `DRAWTRAIL_LIBRARY` | `./library` | Library directory: database and media. Created if missing. The default is git-ignored; keep a real library outside the repository |
| `DRAWTRAIL_ADDR` | `127.0.0.1:4780` | Address the server listens on |
| `DRAWTRAIL_SERVER` | `http://127.0.0.1:4780` | Where the dev web server proxies `/api` |

## Privacy

Real drawings, names, voices and library data never go into this repository. Tests use generated images.
