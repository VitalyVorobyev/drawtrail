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
| Q4 | Roughly how large is the paper backlog, and is it already photographed? | M1-3 |
| Q5 | Interface language: English only, or a second language? | Nothing yet |

## Spikes

| ID | Question | Done when |
|---|---|---|
| M0-S1 | What does iOS Safari actually upload from a file input: HEIC or JPEG? Do real iPhone HEIC files (rotated, Display P3) come out right through the `sips` fallback of ADR 0003? | A note in ADR 0003, tested with a phone over Tailscale |
| M1-S1 | Does audio recording work on the phone without HTTPS (file input with capture), or is a secure context required? | Recorded on a real phone; result decides whether M1-9 needs the Tailscale address. With Tailscale Serve in the plan this may not matter |

## 1. First installation on the MacBook

| ID | Goal | Done when |
|---|---|---|
| M1-12 | Follow [DEPLOYMENT](DEPLOYMENT.md) on the parent's MacBook: `scripts/install.sh` (primary), the login behaviour, Tailscale Serve, the manual restore drill of ADR 0008. **Server, scripts and guide done**; none of this has run on a real machine or under launchd yet | The MacBook answers at one stable Tailscale address; it survives a restart; an export restored in a spare directory passes `verify`; the guide is corrected where it was wrong |
| M0-9 | Server serves the built web app; one command builds a single binary. **Serving done** (`DRAWTRAIL_WEB_DIR`, SPA fallback, cache headers); left: one build command, checked on a fresh checkout with the real web app | A fresh checkout builds and runs with the documented commands |
| M0-10 | End-to-end test: import, restart, verify | Runs in CI with a generated fixture |

## 2. Server: safe retries and hardening

A queue and a Shortcut send the same picture more than once. These make that harmless.

| ID | Goal | Done when |
|---|---|---|
| M1-23 | `on_duplicate=skip` on `POST /api/artworks`: when the same bytes are already an original of a work outside the trash by that artist, answer `200` with that work and create nothing | Posting the same file twice for one artist gives one work; for another artist, a second work; a trashed work does not count; generated fixtures |
| M1-24 | Refuse writes with a foreign `Origin` header (another site cannot write through a family member's browser). Requests without `Origin` and same-origin requests pass | A test posts with a foreign `Origin` and is refused with a code; the web app and the Shortcut still work |
| M1-25 | The replica snapshot carries no PIN hashes ([ADR 0014](adr/0014-macbook-primary-and-device-queue.md)) | A replica's `has_pin` is false for every profile; the ADR 0008 and 0012 texts say so |
| M1-26 | A replica skips the snapshot when nothing changed on the primary | A pull with no change on the primary transfers no snapshot |
| M1-27 | One log line per request: method, route, status, duration. No names, titles or contents | A test reads the log of a few requests and finds no payload |
| M1-3 | Batch import, the server half: a way to ask "do you have these bytes?" before sending. **Web done**: many files or a dropped or picked folder, duplicates flagged from `duplicate_of` with one tap to move the extra copies to the trash, files already in the list skipped on a re-run | Interrupting and re-running, even after a reload, creates no duplicates and loses nothing |
| M0-11 | Derivatives in sRGB: convert embedded colour profiles (for example Display P3 phone photos) when generating thumbnails and previews | A generated wide-gamut fixture yields a derivative with the expected sRGB colours; recipe version bumped |

## 3. Web: upload queue, device setup, whose drawing

| ID | Goal | Done when |
|---|---|---|
| M1-28 | Upload queue on the device ([ADR 0014](adr/0014-macbook-primary-and-device-queue.md)): pictures captured, picked or shared are stored in IndexedDB first and sent with `on_duplicate=skip` when the server answers; the queue shows what waits, survives a reload and a restart of the device, and keeps an entry until the server has confirmed it. Replaces the Cache Storage hand-off of ADR 0013 | Capturing with the server unreachable keeps every picture; when it answers each arrives once; killing the app mid-send loses and duplicates nothing |
| M1-29 | One rule for "whose drawing": a default artist per device, chosen once and used by capture, import and share. A "Set up this device" page shows the server address and artist ID to copy for the iPhone Shortcut | A picture added on a device always goes to that device's artist unless changed on purpose; the page shows both values and copies them |
| M1-30 | The unreachable screen offers the copy on this Mac (`http://127.0.0.1:4780`) where one runs; the replica banner links to the live studio | On the mini, with the MacBook asleep, the live app leads to the copy; the copy leads back |

## 4. UI pass on phones

| ID | Goal | Done when |
|---|---|---|
| M1-31 | Inputs and text areas are at least 16 px, so iOS does not zoom the page when one is focused | No field on the phone makes the page zoom |
| M1-32 | The details panel is simplified for a small screen: the few things people use first, the rest one tap away | On the iPhone the panel fits without hunting; nothing is removed from the desktop |
| M1-18 | Safe-area insets in the viewer and the correction editor: their top bars do not yet keep clear of a notch in landscape (the shell and the capture screens do) | On the iPhone held sideways, no control of the viewer or the editor sits under the notch or the home indicator |
| M1-21 | Tags on the real devices: long press to select on the phone and the iPad (iOS Safari has its own long-press behaviour for links and images), the tag sheet with the on-screen keyboard open, the filter bar on the phone | A batch has been tagged on the iPad without a workaround; what was awkward is fixed or written down |

## 5. Phones: first run

| ID | Goal | Done when |
|---|---|---|
| M1-17 | The installed app on the real devices ([ADR 0013](adr/0013-installable-web-app.md)) and the iPhone Shortcut: the checklist "First run on each device" in [DEPLOYMENT](DEPLOYMENT.md) on the Android phone, the iPhone and the iPad, over the Tailscale address, including the lid-closed test. Known unknowns: how iOS draws the status bar over the light and the dark look, whether iOS clears an unused web app's data (and the queue with it), what Android's share sheet sends for HEIC | Every box is ticked or has a note; the guide and the ADRs are corrected where they were wrong |
| M1-9 | Stories as audio on the real devices. **API and UI done** (record with MediaRecorder on a secure page, file input with `capture` otherwise; play; replace); left: try it on the phones and the iPad | Works on the phone and the iPad (depends on M1-S1) |

## 6. The Mac mini

| ID | Goal | Done when |
|---|---|---|
| M1-33 | The mini as the son's studio and a second copy ([DEPLOYMENT](DEPLOYMENT.md), section 4): the live app installed as a desktop web app; the replica installed with `scripts/install.sh --role replica`; an update from the MacBook with `scripts/remote-update.sh`; the role swap tried once in a spare directory | He edits from the mini; with the MacBook asleep the copy can be browsed; the copy equals the primary after a pull; the swap procedure worked as written |

## Studio, later in M1

| ID | Goal | Done when |
|---|---|---|
| M1-14 | Automatic corner detection as a suggestion in the correction editor | Corners are pre-placed correctly on most plain-background photos; always adjustable |
| M1-15 | A story can be emptied: `PUT /artworks/{id}/story` refuses a story with neither text nor recording, so the web app cannot clear one that was written by mistake (the previous version would still be kept) | Clearing a story works and keeps the revision |
| M1-16 | A full-resolution rendition of a corrected page, for deep zoom. Today a straightened page stops at the 2000 px preview, because the original is the photo before straightening | Zooming into a corrected page shows pencil lines as sharply as an uncorrected one |
| M1-22 | Moving many drawings to the trash is one request per drawing. Fine for dozens; a single bulk request would be kinder for hundreds | Trashing 300 selected drawings is one request, all or nothing |
| M1-19 | Labels are compared trimmed and lower-cased, not Unicode-normalised: the same word typed as composed and as decomposed characters would be two tags. Not seen from the family's keyboards yet | Decide from real labels: normalise (NFC) on the way in, or leave |

## Later, after real use (coarse)

- Photo EXIF date offered as a suggestion for the creation date, never set by itself (ADR 0009: import time is never a creation date).
- Full-text search across titles, stories and tags.
- Timeline by year and by age; then-and-now comparison.
- Integrity report for primary and replica; scheduled backup beyond the replica.
- An outbox for edits made while the primary is out of reach (needs its own ADR; today only adding from phones is queued).
- Local-only suggestions (tags, similar works, duplicate candidates), never generative edits; a second language for the interface. Each needs explicit agreement.

## On hold: Worlds and Exhibitions

The first concept planned two more spaces. They are on hold: no design, no data model, no promise of scope or order. They are to be designed from real use of the Studio and its tags; until then a tag per character or series is the grouping tool. The idea is noted in [PRODUCT](PRODUCT.md#on-hold-worlds-and-exhibitions).

## Not planned

Accounts, cloud sync, public sharing, a native app, a drawing editor, commercial packaging.
