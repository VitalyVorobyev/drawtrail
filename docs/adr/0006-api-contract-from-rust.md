# 0006 — API contract generated from Rust types

- Status: Accepted
- Date: 2026-11-29

## Context

Server and client are written in different languages by one person. Hand-written client types drift silently.

## Decision

- The server's request and response types are the source of truth.
- The server emits an OpenAPI document from them (`utoipa`).
- TypeScript types are generated from that document (`openapi-typescript`) into `apps/web/src/api/generated/`, committed, and excluded from lint and format.
- CI regenerates and fails on any difference.

## Consequences

- A change to the API is visible in review as a diff of generated types.
- The web app uses a thin typed fetch wrapper; no generated client classes.
- The same document describes the API to any later client, such as a capture companion.
- The tools named here are the starting choice; ticket M0-5 may swap one for an equivalent if it does not work with the pinned toolchain, and records that here.

## Outcome (M0-5)

- Both tools are kept: `utoipa` 6 and `openapi-typescript` 7.
- `openapi-typescript` builds its output with the TypeScript 5 compiler API, which TypeScript 7 (pinned for the workspace) does not have. It therefore lives in `tools/api-types`, a small package **outside the Bun workspace** with its own lockfile and its own pinned TypeScript 5. Nothing else may depend on that package.
- `cargo run -p drawtrail-server -- openapi` prints the document. `bun run api:generate` writes it to `apps/web/src/api/generated/openapi.json` and the types to `schema.d.ts` next to it. Both are committed.
- CI runs `bun run api:generate` and fails on `git diff --exit-code`.
- Response fields that can be null are marked `#[schema(required = true)]` so the generated type is `T | null` rather than optional: the server always sends them.
