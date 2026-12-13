# 0012 — A read-only replica on a second machine

- Status: Accepted
- Date: 2026-11-29
- Amended by 0014: the primary is the parent's MacBook; the Mac mini runs the replica as a background second copy, and the snapshot no longer carries PIN hashes
- Amends: 0001 (which said there is one copy and no sync), 0008 (the replica is the scheduled backup)

## Context

The Mac mini holds the only copy. The family wants a second full copy on the MacBook, both as a backup and so the library can be used when the Mac mini is off or out of reach.

Two-way sync between writable copies means conflict handling for every entity. That is a project of its own and is not needed to get a safe second copy.

## Decision

- The same server binary runs in one of two roles: **primary** (the Mac mini, the only writer; *amended by 0014: the MacBook*) or **replica**.
- A replica **pulls** from the primary:
  1. a consistent database snapshot,
  2. the list of original hashes, then every original it does not have yet, verified by hash,
  3. it then swaps in the new database atomically.
- A replica is **read-only**. Every write is refused with the code `read_only_replica`, and the web app shows that it is a copy and when it was last synced.
- Pulls run on a timer while the primary is reachable, and on demand.
- Derivatives are not transferred; the replica builds its own.

## Consequences

- The MacBook has a complete, verified, browsable copy: this is the scheduled backup of ADR 0008, and it is exercised daily instead of sitting unread.
- Browsing, exhibitions and export work on the replica with the Mac mini off.
- New work cannot be added on the replica. Adding offline writes (an outbox that replays to the primary) is the next step if the family needs it, and needs a new ADR.
- If the Mac mini is lost, the replica's library directory is started as a primary. Nothing needs converting.
- A pull that fails part-way leaves the previous database in place; originals already fetched are kept and not fetched again.
- The sync endpoints expose the whole library to anyone who can reach the primary. This is the same trust boundary as the rest of the API (ADR 0007).

## Outcome (R-1, R-2)

- **Settings.** `DRAWTRAIL_ROLE=primary|replica`, `DRAWTRAIL_PRIMARY_URL`, `DRAWTRAIL_SYNC_INTERVAL_SECS` (default 300).
- **Primary.** `GET /api/sync/snapshot` makes a copy of the database with `VACUUM INTO` in `staging/`, which reads inside one transaction while writers carry on, streams it and removes it. `GET /api/sync/originals` lists every distinct hash with its size, paged by hash. Originals travel through the existing media endpoint.
- **Order of a pull.** Originals first (the listing, then every file the copy lacks, four at a time), then the snapshot, then any original the snapshot refers to that was imported in between, then the swap. Rows never arrive before their bytes. Each file is hashed while it is written to `staging/` and enters the store only if the hash is its name.
- **The snapshot is checked in staging:** SQLite integrity check, migrations (a snapshot from an older primary is upgraded; one from a newer primary is refused with `schema_mismatch`), foreign keys, library ID.
- **The swap is one SQLite transaction, not a file replacement.** The snapshot is attached and every table's rows are replaced inside `BEGIN IMMEDIATE … COMMIT`. Readers see the old library or the new one and never a mixture; a crash at any instant leaves the old one, by SQLite's own guarantee. It happens only when something changed (see the revision below). Replacing the database file under an open connection pool would have meant closing and reopening the pool around a rename and getting the `-wal` and `-shm` files right; this way there is nothing to get right. The cost is copying every row at each pull, which for tens of thousands of rows is milliseconds.
- **Identity.** A replica whose library is untouched (nothing but what a first start creates) takes the primary's library ID with its first snapshot. A library with content of its own and a different ID is never overwritten: `library_mismatch`.
- **Read-only** is one layer over the whole API: any method other than GET, HEAD and OPTIONS answers `409 read_only_replica`. Two requests are exempt: `POST /api/sync/pull`, and `POST /api/profiles/{id}/verify-pin`, which changes nothing. Since a replica holds no PIN hashes (below), `verify-pin` there answers `409 pin_not_set`.
- **State.** `GET /api/library` carries `role` and, for a replica, `replica` (the same object as `GET /api/sync/status`): primary URL, last attempt, last success, outcome, error code, originals present and expected. The lasting part is kept in `replica-state.json` in the library directory.
- **Files deleted on the primary stay on the replica** as orphans. A backup does not delete on its own; `verify` lists them.
- **HTTP client:** `reqwest` with `rustls` (the `ring` provider) and the operating system's certificate store, so a Tailscale `https://` name and plain `http://` both work. Connecting times out after 10 s, a silent connection after 60 s.
- **No PIN hashes on a replica** (ADR 0014). The primary empties `profile.pin_hash` in its snapshot copy, with `secure_delete` so the old bytes do not stay in the file. A replica also clears them when it swaps a snapshot in, so a primary older than this rule and hashes pulled before it leave none behind.
- **A pull without change takes no snapshot.** `GET /api/sync/revision` answers an opaque `revision`. It is made of the schema version, an epoch and a counter in the one-row `library_revision` table, which triggers bump on every insert, update and delete of `library` and of every content table (migration 0004, schema version 4; a test checks that every table has its three triggers). Counts, largest row IDs, `updated_at` and `PRAGMA data_version` were rejected: each misses some change or does not survive a restart. A replica remembers the primary's revision of its last snapshot and its own revision just after the swap, in `replica-state.json`. When both are unchanged it skips the snapshot and the swap; the originals listing still runs. The primary draws a new epoch at every start, so a database put back from a backup never repeats a revision with other rows; the cost is one full pull after each restart of the primary. A primary without the endpoint (`404`) is pulled from in full, as before.
- **Not done:** the web app does not show replica state yet (R-3). TLS against a real Tailscale address has not been tried; the tests use `http://127.0.0.1`.
