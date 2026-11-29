# Backlog

Tickets for the next milestones. Each has a goal and a "done when". Finished tickets are deleted from this file; history is in git. Order within a milestone is the suggested order of work.

Conventions: one ticket, one concern, one pull request. A ticket that changes a decision updates or adds an ADR.

## Open questions for the family

| # | Question | Blocks |
|---|---|---|
| Q3 | Which apps does he draw in digitally, and what do they export (image, project file, time-lapse)? | M1-4 |
| Q4 | Roughly how large is the paper backlog, and is it already photographed? | M1-3 |
| Q5 | Interface language: English only, or a second language for him? | M5 |

## Spikes

| ID | Question | Done when |
|---|---|---|
| M0-S1 | How do we decode HEIC on the server, and under what licence? What does iOS Safari actually upload from a file input: HEIC or JPEG? | A note in ADR 0003 with the chosen decoder, tested with a phone on the home network |
| M0-S2 | Can `@vitavision/stage2d` be used with our own look, given that it depends on `@vitavision/ui`? | A zoomable image on a page styled only with DrawTrail tokens; bundle cost noted in ADR 0005 |
| M1-S1 | Does audio recording work on the phone without HTTPS (file input with capture), or is a secure context required? | Recorded on a real phone; result decides whether M1-9 needs the Tailscale address |

## M0 — Skeleton

| ID | Goal | Done when |
|---|---|---|
| M0-1 | Library directory and database: configuration, migrations for `library`, `profile`, `artwork`, `page`, `media_asset`; UUIDv7 IDs; one default profile created at first start | Server starts on an empty directory, creates the library, and reopens it unchanged |
| M0-2 | Media store: streaming upload to staging, SHA-256, atomic commit to `originals/`, idempotent on repeat | Stored bytes equal source bytes; tests kill the process at each step and the library reopens consistent |
| M0-3 | Derivatives: thumbnail and preview with correct orientation and sRGB; in-process job queue | Deleting `derived/` and reloading the wall rebuilds everything |
| M0-4 | API: list and read artworks, upload an image as a new one-page artwork, serve media with range and immutable caching | Endpoints covered by tests using generated images |
| M0-5 | API contract: OpenAPI generated from Rust types, TypeScript types generated from it, drift check in CI | Changing a Rust response type without regenerating fails CI |
| M0-6 | Design tokens and app shell: DrawTrail's own colour, type and spacing tokens, light and dark; navigation for the three spaces (two of them empty states) | Shell passes an accessibility check in both themes; no hard-coded colours outside the token file |
| M0-7 | The wall: virtualised grid of thumbnails that lays out before images load; import by drag-and-drop and file picker with per-file progress and errors | 2,000 generated works scroll smoothly on the iPad |
| M0-8 | Detail view: full-screen zoom and pan with touch and mouse; previous / next | Pinch-zoom to original pixels on iPad and phone |
| M0-9 | Server serves the built web app; one command builds a single binary | A fresh checkout builds and runs with the documented commands |
| M0-10 | End-to-end test: import, restart, verify | Runs in CI with a generated fixture |

## M1 — Studio

| ID | Goal | Done when |
|---|---|---|
| M1-1 | Capture flow on the phone: camera, review, save; artist preselected | Photograph to saved in under ten seconds, no typing |
| M1-2 | Correction editor: four corners and quarter-turn rotation, stored as a recipe; server-side warp | Recipe can be changed and reset; the original file is byte-identical afterwards |
| M1-3 | Batch import: many files or a folder, resumable, duplicates flagged by hash, photo dates offered as suggestions | Interrupting and re-running creates no duplicates and loses nothing |
| M1-4 | Multi-page works and attachments: add, reorder, remove pages; attach project file and time-lapse | A ten-page sketchbook and a digital work with its project file both round-trip through export |
| M1-5 | Details: title, approximate date with precision, medium, state, where the paper is kept | "Summer 2024", "2023" and "unknown" can each be entered and sort sensibly |
| M1-6 | Profiles: picker, add and edit, optional PIN for adults | Favourites and authorship follow the chosen profile |
| M1-7 | Favourites and tags, with filters on the wall | Each profile sees its own favourites |
| M1-8 | Stories as text, and parent comments, shown separately | Editing a story keeps the previous version |
| M1-9 | Stories as audio: record, play, replace | Works on the phone and the iPad (depends on M1-S1) |
| M1-10 | Trash: delete, undo, empty (adult only), file clean-up | A file shared by two works survives deleting one of them |
| M1-11 | Export and restore, with verification and safe handling of bad archives | Round-trip test passes; corrupted, truncated and path-escaping archives are rejected with a clear report |
| M1-12 | Home-network access: bind address setting, secure context per ADR 0007 | Phone, iPad and Mac all reach it by one stable address |
| M1-13 | Run as a service on the Mac mini; integrity-check command | Survives a reboot; the check reports orphans and missing files |
| M1-14 | Automatic corner detection as a suggestion in the correction editor | Corners are pre-placed correctly on most plain-background photos; always adjustable |

## Replica (ADR 0012)

| ID | Goal | Done when |
|---|---|---|
| R-1 | Primary: snapshot and original-listing endpoints | A consistent snapshot can be fetched while writes are happening |
| R-2 | Replica role: pull, verify, atomic swap, read-only API, timer | A replica started empty becomes a byte-identical copy; an interrupted pull leaves the old copy usable |
| R-3 | Web app shows replica state and last sync; write controls hidden | Visible on every screen of a replica |

## M2 — Worlds (coarse)

- Lore entities: create, edit, portrait, parent world.
- Mark appearances from the artwork view; reference sheets.
- Entity page with appearances in time order; lore notes as stories.
- Series; typed links between works.
- Look at worldbuilding tools for interaction ideas before designing (see CONCEPT_REVIEW).

## M3 — Exhibitions (coarse)

- Exhibition editor: pick, order, wall text, audio guide.
- Presentation mode and remote control from a second device.
- Export as PDF and as a self-contained folder.

## M4 — Rediscovery and hardening (coarse)

- Full-text search.
- Timeline by year and by age; then-and-now comparison.
- Scheduled backup with integrity report.
- Offline capture queue on the phone.
