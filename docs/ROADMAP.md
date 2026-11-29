# Roadmap

Each milestone is a vertical slice the family can use. Tickets are in [BACKLOG.md](BACKLOG.md). A milestone is not started until the previous one is in daily use.

| | Milestone | What he gets | State |
|---|---|---|---|
| — | Workspace | Docs, ADRs, toolchain skeleton | Done 2026-11-29 |
| M0 | Skeleton | A wall with his first imported drawings | Next |
| M1 | Studio | A place for all his work, old and new, safely backed up | |
| M2 | Worlds | Pages for his characters, places and worlds | |
| M3 | Exhibitions | Shows he curates and presents on the TV | |
| M4 | Rediscovery and hardening | Search, then-and-now, unattended backups | |
| M5 | Optional | Decided separately | |

## M0 — Skeleton

- Library directory, database, media store with immutable originals.
- Import images by drag-and-drop or file picker.
- Thumbnails; the wall; a zoomable detail view.
- Server serves the web app; one binary.

**Done when:** a real image is imported, shown on the wall, opened at full zoom, and is still there after a server restart, with the network cable unplugged from the internet. Imported bytes compare equal to the source file.

## M1 — Studio

- Phone capture; four-corner straighten and crop; originals untouched.
- Batch import of the backlog; duplicates flagged, not merged.
- Multi-page works.
- Title, approximate date, medium, tags, where the paper is kept.
- Favourites per profile; stories as text and audio; parent comments.
- Profiles and the profile picker; trash with undo.
- Export and restore.
- Runs as a service on the Mac mini, reachable from the home network.
- Read-only replica on the MacBook (ADR 0012).

**Done when:**

- He uses it for new paper and digital work without help.
- A capture takes under ten seconds and needs no typing.
- The existing backlog is imported.
- An export restored on a second machine shows every work, page, story and favourite, and every original compares equal.
- An interrupted batch import can be re-run with no loss and no duplicates.

## M2 — Worlds

- Characters, places, worlds and things, with portrait, summary and notes.
- Mark who and what appears in a work; mark reference sheets.
- Entity page: every appearance in time order.
- Series; links between works (redraw of, continues, inspired by).

**Done when:** he has created at least one world with characters on his own initiative, and a character page shows its history across years.

## M3 — Exhibitions

- Create, order, title; wall text and audio guide per piece.
- Presentation mode for the TV, driven from a phone or keyboard.
- Export a show as PDF or a self-contained folder.

**Done when:** a family opening night has been run from the TV, and one show has been handed to a relative as an export.

## M4 — Rediscovery and hardening

- Search across titles, stories, tags and lore.
- Timeline by year and age; then-and-now side by side.
- Integrity report for primary and replica.
- Upload queue for captures made away from home.

**Done when:** the replica has synced unattended for a month and a restore from it passes; a capture made outside the house arrives on its own after coming home.

## M5 — Optional, each needs explicit agreement

- Local-only suggestions: tags, similar works, duplicate candidates. Never generative edits.
- Read-only exhibition access for relatives.
- Printed books; QR codes that play the audio guide.
- A second language for the interface.

## Not planned

Accounts, cloud sync, public sharing, a native app, a drawing editor, commercial packaging.
