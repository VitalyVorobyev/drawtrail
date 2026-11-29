# DrawTrail

**Every drawing tells a story.**

DrawTrail is a young artist's studio and lore book, backed by a private family archive. It keeps photographed paper drawings and digital artwork, the artist's own stories about them, the characters and worlds that run through them, and the exhibitions he curates.

It runs on one computer at home. No account, no cloud, no internet needed.

The first and only customer is the developer's own family. Working name; not legally cleared.

## Status

Workspace and toolchain skeleton only. No features yet. Next: milestone M0 in [docs/BACKLOG.md](docs/BACKLOG.md).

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
| Run the server (port 4780) | `cargo run -p drawtrail-server` |
| Run the web app with hot reload (proxies `/api` to the server) | `bun run dev` |
| All web checks: lint, format, types, tests, build | `bun run check` |
| Individual web checks | `bun run lint` · `bun run format:check` · `bun run typecheck` · `bun run test` · `bun run build` |
| Apply formatting | `bun run format` · `cargo fmt` |
| All server checks | `cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test` |

Health check: `curl http://127.0.0.1:4780/api/health`.

Settings (environment variables):

| Variable | Default | Meaning |
|---|---|---|
| `DRAWTRAIL_ADDR` | `127.0.0.1:4780` | Address the server listens on |
| `DRAWTRAIL_SERVER` | `http://127.0.0.1:4780` | Where the dev web server proxies `/api` |

## Privacy

Real drawings, names, voices and library data never go into this repository. Tests use generated images.
