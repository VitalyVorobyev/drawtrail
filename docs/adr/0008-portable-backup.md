# 0008 — Portable export, backup and restore drill

- Status: Accepted
- Date: 2026-11-29

## Context

The Mac mini holds the only copy and is also a child's daily computer. Commercial analogs lose users' data through shutdowns and paywalled export. A backup that has never been restored is a hope, not a backup.

## Decision

- **Export format:** a directory or ZIP containing `manifest.json` and `originals/<sha256>`. The manifest carries a schema version, the library ID and every entity with its stable ID. Derivatives are excluded.
- **Restore** goes into an empty library, verifies every checksum and reference, rejects absolute or escaping paths, and reports precisely what failed.
- **Export and restore ship in M1**, before the library holds work that exists nowhere else.
- **Scheduled backup (M4):** a consistent database snapshot plus new originals, copied to a second disk, with an integrity report.
- **Restore drill:** an automated round-trip test in CI, and a manual restore on a second machine as part of finishing M1.

## Consequences

- The manifest is a public format in miniature: changes need a version bump and a reader for old versions.
- The library can be read without DrawTrail: files are ordinary images named by hash, and the manifest is JSON.
- A copy of a live SQLite file made by a sync tool may be inconsistent. The documented backup is the export or the snapshot.
- A second physical location for backups is the family's responsibility (BACKLOG Q2).
