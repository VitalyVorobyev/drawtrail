# 0012 — A read-only replica on a second machine

- Status: Accepted
- Date: 2026-11-29
- Amends: 0001 (which said there is one copy and no sync), 0008 (the replica is the scheduled backup)

## Context

The Mac mini holds the only copy. The family wants a second full copy on the MacBook, both as a backup and so the library can be used when the Mac mini is off or out of reach.

Two-way sync between writable copies means conflict handling for every entity. That is a project of its own and is not needed to get a safe second copy.

## Decision

- The same server binary runs in one of two roles: **primary** (the Mac mini, the only writer) or **replica**.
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
