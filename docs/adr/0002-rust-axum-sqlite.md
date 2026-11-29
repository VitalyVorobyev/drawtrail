# 0002 — Rust, Axum and SQLite in one binary

- Status: Accepted
- Date: 2026-11-29

## Context

The server streams large files, computes hashes, transforms images and must never corrupt the library. The developer works in Rust and has image-processing experience there. One family means one writer process and small data: thousands of works, not millions.

## Decision

- Rust with Axum for HTTP and Tokio as the runtime.
- SQLite in WAL mode, accessed through SQLx with migrations in the repository.
- The server also serves the built web app, so a deployment is one binary plus the library directory.
- Background work (derivatives) runs in-process with bounded concurrency.

## Consequences

- No database server, container or message queue to operate.
- SQLite suffices because only this process touches the file. A second writer is not supported.
- Image decoding in Rust has gaps, notably HEIC (spike M0-S1).
- Full-text search can use SQLite's FTS5 when M4 needs it.
