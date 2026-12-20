# Backlog

Tickets in the order of work. Each has a goal and a "done when". Finished tickets are deleted from this file; history is in git. A milestone is not started until the previous one is in daily use.

Conventions: one ticket, one concern, one pull request. A ticket that changes a decision updates or adds an ADR. A ticket marked **API done** has its server side finished and tested (endpoints in the README); what is left is the web app.

## Where this stands

The Studio, with tags, is the product. What comes after it is decided from real use, not from this page. The parent is the main user for now; the primary is the parent's MacBook ([ADR 0014](adr/0014-macbook-primary-and-device-queue.md)).

| | Milestone | What the family gets | State |
|---|---|---|---|
| M0 | Skeleton | A wall with the first imported drawings | Built; a few tickets left |
| M1 | Studio | A place for all the work, old and new, sorted with the artist's own tags, safely backed up | Built; not yet installed on the family's machines or tried on their devices |
| — | Worlds, Exhibitions | Ideas only | On hold, not designed |
| — | Rediscovery and hardening | Search, then-and-now, unattended backups | Later, after real use |

**M0 done when:** a real image is imported, shown on the wall, opened at full zoom, and is still there after a restart, with the internet unplugged. Imported bytes equal the source file.

**M1 done when:**

- The artist uses it for new paper and digital work without help.
- A capture takes under ten seconds and needs no typing.
- The existing backlog of paper drawings is imported.
- The artist and a parent have sorted part of it with tags, and drawings are found by them.
- An export restored on a second machine shows every work, page, story, favourite and tag, and every original compares equal.
- An interrupted batch import can be re-run with no loss and no duplicates.

## Open questions for the family

| # | Question | Blocks |
|---|---|---|
| Q3 | Which apps does the artist draw in digitally, and what do they export (image, project file, time-lapse)? | M1-4 |
| Q4 | Roughly how large is the paper backlog, and is it already photographed? | Importing the backlog (M1 done) |
| Q5 | Interface language: English only, or a second language? | Nothing yet |

## Spikes

| ID | Question | Done when |
|---|---|---|
| M0-S1 | What does iOS Safari actually upload from a file input: HEIC or JPEG? Do real iPhone HEIC files (rotated, Display P3) come out right through the `sips` fallback of ADR 0003? | A note in ADR 0003, tested with a phone over HTTPS |
| M1-S1 | Does audio recording work on the phone without HTTPS (file input with capture), or is a secure context required? | Recorded on a real phone; result decides whether M1-9 needs the HTTPS address. With Cloudflare Tunnel in the plan this may not matter |

## 1. First installation on the MacBook

| ID | Goal | Done when |
|---|---|---|
| M1-12 | Follow [DEPLOYMENT](DEPLOYMENT.md) on the parent's MacBook: `scripts/install.sh --allowed-hosts drawtrail.vitavision.dev` (primary), the login behaviour, Cloudflare Tunnel + Access, the manual restore drill of ADR 0008. **Server, scripts and guide done**; none of this has run on a real machine or under launchd yet | The MacBook answers at `https://drawtrail.vitavision.dev` behind the email allowlist; it survives a restart; an export restored in a spare directory passes `verify`; the guide is corrected where it was wrong |
| M0-9 | Server serves the built web app; one command builds a single binary. **Serving done** (`DRAWTRAIL_WEB_DIR`, SPA fallback, cache headers); left: one build command, checked on a fresh checkout with the real web app | A fresh checkout builds and runs with the documented commands |
| M0-10 | End-to-end test: import, restart, verify | Runs in CI with a generated fixture |

## 2. Server

| ID | Goal | Done when |
|---|---|---|
| M0-11 | Derivatives in sRGB: convert embedded colour profiles (for example Display P3 phone photos) when generating thumbnails and previews | A generated wide-gamut fixture yields a derivative with the expected sRGB colours; recipe version bumped |

## 3. Web: the upload queue on real phones

The queue, "Set up this device", the device's artist and the links between the live app and the copy are built ([ADR 0014](adr/0014-macbook-primary-and-device-queue.md)) and tried in desktop Chromium only.

| ID | Goal | Done when |
|---|---|---|
| M1-34 | The outbox's storage on iOS: how many full-resolution photos the home-screen app keeps before it says they are not kept, whether `navigator.storage.persist()` is granted there, and whether a week unused clears what waits | Measured on the iPhone and noted in ADR 0014; if the limit is within reach of a normal capture session, the app warns before it is reached |

## 4. UI on phones

The pass (16 px fields, focus, safe areas, the details sheet, one Banner, lazy viewer) is done and checked in emulated WebKit only; the real iPhone is part of M1-17.

| ID | Goal | Done when |
|---|---|---|
| M1-21 | Tags on the real devices: long press to select on the phone and the iPad (iOS Safari has its own long-press behaviour for links and images), the tag sheet with the on-screen keyboard open, the filter bar on the phone | A batch has been tagged on the iPad without a workaround; what was awkward is fixed or written down |
| M1-35 | The wall has no character: a plain justified grid. Three directions are mocked up (paper-like sheets with uneven rhythm; season and year dividers from approximate dates; a large newest lead tile). **Waiting for the owner's choice**; nothing built | One direction chosen and built on the wall, with unknown dates and the select mode still working; no counts, streaks or scores |

## 5. Phones: first run

| ID | Goal | Done when |
|---|---|---|
| M1-17 | The installed app on the real devices ([ADR 0013](adr/0013-installable-web-app.md)) and the iPhone Shortcut: the checklist "First run on each device" in [DEPLOYMENT](DEPLOYMENT.md) on the Android phone, the iPhone and the iPad, over `https://drawtrail.vitavision.dev`, including the lid-closed (`530`) and expired-session (`401`) tests. Known unknowns: how iOS draws the status bar over the light and the dark look, whether iOS clears an unused web app's data (and the queue with it), what Android's share sheet sends for HEIC | Every box is ticked or has a note; the guide and the ADRs are corrected where they were wrong |
| M1-9 | Stories as audio on the real devices. **API and UI done** (record with MediaRecorder on a secure page, file input with `capture` otherwise; play; replace); left: try it on the phones and the iPad | Works on the phone and the iPad (depends on M1-S1) |

## 6. The Mac mini

| ID | Goal | Done when |
|---|---|---|
| M1-33 | The mini as the son's studio and a second copy ([DEPLOYMENT](DEPLOYMENT.md), section 4): the live app installed as a desktop web app; the replica installed with `scripts/install.sh --role replica`; an update from the MacBook with `scripts/remote-update.sh`; the role swap tried once in a spare directory | He edits from the mini; with the MacBook asleep the live app's "can't reach" screen leads to the copy and the copy's banner leads back; the copy equals the primary after a pull; the swap procedure worked as written |

## Studio, later in M1

| ID | Goal | Done when |
|---|---|---|
| M1-14 | Automatic corner detection as a suggestion in the correction editor | Corners are pre-placed correctly on most plain-background photos; always adjustable |
| M1-15 | A story can be emptied: `PUT /artworks/{id}/story` refuses a story with neither text nor recording, so the web app cannot clear one that was written by mistake (the previous version would still be kept) | Clearing a story works and keeps the revision |
| M1-16 | A full-resolution rendition of a corrected page, for deep zoom. Today a straightened page stops at the 2000 px preview, because the original is the photo before straightening | Zooming into a corrected page shows pencil lines as sharply as an uncorrected one |
| M1-22 | Moving many drawings to the trash is one request per drawing. Fine for dozens; a single bulk request would be kinder for hundreds | Trashing 300 selected drawings is one request, all or nothing |
| M1-19 | Labels are compared trimmed and lower-cased, not Unicode-normalised: the same word typed as composed and as decomposed characters would be two tags. Not seen from the family's keyboards yet | Decide from real labels: normalise (NFC) on the way in, or leave |

## Later, after real use (coarse)

- Photo EXIF date: done (2026-12-19, amended ADR 0009) — extracted on import for JPEG/PNG/WebP/TIFF/HEIC into `media_asset.capture_metadata` and auto-filled as `created_date` (`day` precision); `backfill-dates` updates existing undated artworks.
- Full-text search across titles, stories and tags.
- Timeline by year and by age; then-and-now comparison.
- Integrity report for primary and replica; scheduled backup beyond the replica.
- An outbox for edits made while the primary is out of reach (needs its own ADR; today only adding from phones is queued).
- Local-only suggestions (tags, similar works, duplicate candidates), never generative edits; a second language for the interface. Each needs explicit agreement.

## On hold: Worlds and Exhibitions

The first concept planned two more spaces. They are on hold: no design, no data model, no promise of scope or order. They are to be designed from real use of the Studio and its tags; until then a tag per character or series is the grouping tool. The idea is noted in [PRODUCT](PRODUCT.md#on-hold-worlds-and-exhibitions).

## Not planned

Accounts, cloud sync, public sharing, a native app, a drawing editor, commercial packaging.
