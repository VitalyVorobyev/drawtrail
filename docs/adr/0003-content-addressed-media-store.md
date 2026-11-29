# 0003 — Immutable content-addressed originals, derivatives as cache

- Status: Accepted
- Date: 2026-11-29

## Context

Original files are irreplaceable; the paper may be lost. Corrections, thumbnails and previews can always be made again. Mixing the two makes backup large and integrity hard to check.

## Decision

- An imported file is stored once under `originals/`, named by its SHA-256, and never modified, re-encoded or stripped.
- A file is written to staging, fsynced, renamed into place, and only then referenced by a database row.
- Everything computed from an original (thumbnail, preview, straightened image) lives in `derived/`, keyed by source hash and recipe. It is a cache: never exported, safe to delete.
- Straightening and cropping are stored as a recipe on the page, not as a new file.
- Media is never stored as database blobs.

## Consequences

- Integrity is checkable at any time by re-hashing.
- Backups are incremental for free: an original, once copied, never changes.
- Identical bytes are stored once even if used by two works. Equal bytes do not imply the same work; duplicates are flagged, not merged.
- Deleting a file needs a reference check across all works, including the trash.
- Changing how derivatives are made means bumping the recipe version and letting the cache rebuild.
- Open: HEIC decoding for derivatives (spike M0-S1). Whatever the outcome, the HEIC original is kept as uploaded.
