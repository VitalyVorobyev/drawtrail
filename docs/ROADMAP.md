# Roadmap

Each milestone is a vertical slice the family can use. Tickets are in [BACKLOG.md](BACKLOG.md). A milestone is not started until the previous one is in daily use.

The direction for now: the Studio, with tags, is the product. What comes after it is decided from real use, not from this page.

| | Milestone | What he gets | State |
|---|---|---|---|
| — | Workspace | Docs, ADRs, toolchain skeleton | Done 2026-11-29 |
| M0 | Skeleton | A wall with his first imported drawings | Built; a few tickets left |
| M1 | Studio | A place for all his work, old and new, sorted with his own tags, safely backed up | Built; not yet installed on the family's machines or tried on their devices |
| — | Worlds, Exhibitions | Ideas only | On hold, not designed |
| — | Rediscovery and hardening | Search, then-and-now, unattended backups | Later, after real use |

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
- Title, approximate date, medium, where the paper is kept.
- Tags: on one drawing or on many at once; filter by several, group the wall by tag, a page of all tags; rename, colour, cover, merge, delete.
- Favourites per profile; stories as text and audio; parent comments.
- Profiles and the profile picker; trash with undo.
- Export and restore.
- Runs as a service on the Mac mini, reachable from the home network.
- Read-only replica on the MacBook (ADR 0012).

**Done when:**

- He uses it for new paper and digital work without help.
- A capture takes under ten seconds and needs no typing.
- The existing backlog is imported.
- He and a parent have sorted part of the backlog with tags, and he finds drawings by them.
- An export restored on a second machine shows every work, page, story, favourite and tag, and every original compares equal.
- An interrupted batch import can be re-run with no loss and no duplicates.

## On hold: Worlds and Exhibitions

The first concept planned two more spaces as milestones M2 and M3. They are on hold. There is no design, no data model and no promise of scope or order.

- **Worlds**: pages for characters, places and worlds that gather the drawings they appear in.
- **Exhibitions**: shows he curates and presents to the family.

They are to be designed from real use: once the family has lived with the Studio and its tags, what is missing will be clearer than it can be on paper. Until then a tag per character or per series is the grouping tool.

## Later, after real use

Not scheduled. Candidates, to be weighed against what the family asks for:

- Search across titles, stories and tags.
- Timeline by year and age; then-and-now side by side.
- Integrity report for primary and replica.
- Upload queue for captures made away from home.

## Optional, each needs explicit agreement

- Local-only suggestions: tags, similar works, duplicate candidates. Never generative edits.
- A second language for the interface.

## Not planned

Accounts, cloud sync, public sharing, a native app, a drawing editor, commercial packaging.
