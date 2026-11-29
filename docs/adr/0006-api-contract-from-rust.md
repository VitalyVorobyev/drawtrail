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
