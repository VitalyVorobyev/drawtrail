# Backlog

Tickets for the next milestones. Each has a goal and a "done when". Finished tickets are deleted from this file; history is in git. Order within a milestone is the suggested order of work.

Conventions: one ticket, one concern, one pull request. A ticket that changes a decision updates or adds an ADR.

A ticket marked **API done** has its server side finished and tested (endpoints in the README); what is left is the web app.

## Open questions for the family

| # | Question | Blocks |
|---|---|---|
| Q3 | Which apps does he draw in digitally, and what do they export (image, project file, time-lapse)? | M1-4 |
| Q4 | Roughly how large is the paper backlog, and is it already photographed? | M1-3 |
| Q5 | Interface language: English only, or a second language for him? | M5 |

## Spikes

| ID | Question | Done when |
|---|---|---|
| M0-S1 | What does iOS Safari actually upload from a file input: HEIC or JPEG? Do real iPhone HEIC files (rotated, Display P3) come out right through the `sips` fallback of ADR 0003? | A note in ADR 0003, tested with a phone on the home network |
| M1-S1 | Does audio recording work on the phone without HTTPS (file input with capture), or is a secure context required? | Recorded on a real phone; result decides whether M1-9 needs the Tailscale address |

## M0 — Skeleton

| ID | Goal | Done when |
|---|---|---|
| M0-9 | Server serves the built web app; one command builds a single binary. **Serving done** (`DRAWTRAIL_WEB_DIR`, SPA fallback, cache headers); left: one build command, checked on a fresh checkout with the real web app | A fresh checkout builds and runs with the documented commands |
| M0-10 | End-to-end test: import, restart, verify | Runs in CI with a generated fixture |
| M0-11 | Derivatives in sRGB: convert embedded colour profiles (for example Display P3 phone photos) when generating thumbnails and previews | A generated wide-gamut fixture yields a derivative with the expected sRGB colours; recipe version bumped |

## M1 — Studio

| ID | Goal | Done when |
|---|---|---|
| M1-3 | Batch import, the server half: a way to ask "do you have these bytes?" before sending, and photo dates offered as suggestions. **Web done**: many files or a dropped or picked folder, duplicates flagged from `duplicate_of` with one tap to move the extra copies to the trash, files already in the list skipped on a re-run | Interrupting and re-running, even after a reload, creates no duplicates and loses nothing |
| M1-9 | Stories as audio on the real devices. **API and UI done** (record with MediaRecorder on a secure page, file input with `capture` otherwise; play; replace); left: try it on the phone and the iPad | Works on the phone and the iPad (depends on M1-S1) |
| M1-12 | First real installation, following [DEPLOYMENT](DEPLOYMENT.md): `scripts/install.sh` on the Mac mini (primary) and the MacBook (replica), Tailscale Serve, the app on the phone's home screen, an update from the MacBook with `scripts/remote-update.sh`, and the manual restore drill of ADR 0008. **Server, scripts and guide done**; none of this has run on the real machines or under launchd yet | Phone, iPad and Mac all reach it by one stable address; it survives a reboot of the mini; the MacBook's copy is equal; an export restored on the MacBook passes `verify`; the guide is corrected where it was wrong |
| M1-14 | Automatic corner detection as a suggestion in the correction editor | Corners are pre-placed correctly on most plain-background photos; always adjustable |
| M1-15 | A story can be emptied: `PUT /artworks/{id}/story` refuses a story with neither text nor recording, so the web app cannot clear one that was written by mistake (the previous version would still be kept) | Clearing a story works and keeps the revision |
| M1-16 | A full-resolution rendition of a corrected page, for deep zoom. Today a straightened page stops at the 2000 px preview, because the original is the photo before straightening | Zooming into a corrected page shows pencil lines as sharply as an uncorrected one |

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
