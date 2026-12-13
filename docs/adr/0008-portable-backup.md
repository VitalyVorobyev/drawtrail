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

## Outcome (M1-11, M1-13)

- **Commands** of the server binary: `export --out <dir or .zip>`, `restore --from <dir or .zip>`, `verify`, and `snapshot --out <file>` (a consistent copy of the database alone, used before updates). `GET /api/export` streams the same ZIP to an adult profile's browser. Each command prints one JSON document and ends with status 0 or 1.
- **Manifest, version 1.** `format` (`drawtrail-export`), `manifest_version`, `app_version`, `schema_version`, `exported_at`, `library` (`id`, `name`, `created_at`), `originals` (`sha256`, `size_bytes`, `path`), and `tables`: for each table its rows as objects of column name to value, exactly as stored. Nothing in the writer or the reader knows a table's columns; they come from the schema. A new table is added to one list (`db::CONTENT_TABLES`, checked against the schema by a test) and appears in the export. The `library_revision` table (ADR 0012) is bookkeeping, not content: it is not exported, restored or replicated, and a restored library starts its own.
- **When the version is bumped.** Adding a table or a column does not need it: a reader fills columns a manifest lacks with their defaults, and refuses tables and columns it does not know. Renaming or removing something, or changing what a value means, does. Restore refuses a `manifest_version` or a `schema_version` newer than its own.
- **PIN hashes are not exported.** A PIN is four to eight digits; its hash is as good as the PIN to anyone with the file, an export is the one copy of the library that is meant to leave the house, and people reuse PINs. The manifest says `"pin_hashes": "omitted"` and a restored library has profiles without PINs. The replica snapshot carries none either (ADR 0014): the primary empties them in its copy, and a replica clears any it still holds when it takes a snapshot. A replica promoted to primary has profiles without PINs, as after a restore.
- **Layout in the archive.** `manifest.json` and `originals/<sha256>`, flat. In a ZIP the originals are stored without compression. Derivatives and orphan files are not exported.
- **Restore never follows a name.** An entry is accepted only as `manifest.json` or `originals/<64 hex digits>`; the file is written under a path made from the validated hash. Absolute paths, `..`, backslashes, drive letters and symbolic links are `unsafe_path`; anything else unknown is `unexpected_entry` (files macOS adds on its own are ignored).
- **All or nothing.** The library is built in a hidden directory next to the target: every file is hashed while copied, rows go into a new database, `PRAGMA foreign_key_check` and a check that every asset has its file run before commit. Only a restore without a single problem is renamed into place; otherwise the directory is removed. The target must not exist or be empty.
- **The report** lists every problem as a code with a path or a table and row ID, up to 200 of them. Codes are listed in `restore.rs`.
- **Integrity check.** `verify` runs SQLite's integrity and foreign-key checks, re-hashes every original a row refers to, and walks the store. Missing and corrupt files fail it; orphans and stray files are reported without failing, since an orphan is harmless (ADR 0003).
- **Export checks too.** A file that no longer matches its name stops the export instead of travelling in it.
- **Not done:** the manual restore drill on a second machine (backlog M1-12), and the scheduled backup of M4, whose job the replica now does (ADR 0012).
