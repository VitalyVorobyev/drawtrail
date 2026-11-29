# Backlog

Tickets for the next milestones. Each has a goal and a "done when". Finished tickets are deleted from this file; history is in git. Order within a milestone is the suggested order of work.

Conventions: one ticket, one concern, one pull request. A ticket that changes a decision updates or adds an ADR.

A ticket marked **API done** has its server side finished and tested (endpoints in the README); what is left is the web app.

## Open questions for the family

| # | Question | Blocks |
|---|---|---|
| Q3 | Which apps does he draw in digitally, and what do they export (image, project file, time-lapse)? | M1-4 |
| Q4 | Roughly how large is the paper backlog, and is it already photographed? | M1-3 |
| Q5 | Interface language: English only, or a second language for him? | Nothing yet |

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
| M1-12 | First real installation, following [DEPLOYMENT](DEPLOYMENT.md): `scripts/install.sh` on the Mac mini (primary) and the MacBook (replica), Tailscale Serve, the app on the phones' and the iPad's home screens (M1-17), an update from the MacBook with `scripts/remote-update.sh`, and the manual restore drill of ADR 0008. **Server, scripts and guide done**; none of this has run on the real machines or under launchd yet | Phone, iPad and Mac all reach it by one stable address; it survives a reboot of the mini; the MacBook's copy is equal; an export restored on the MacBook passes `verify`; the guide is corrected where it was wrong |
| M1-17 | The installed app on the real devices ([ADR 0013](adr/0013-installable-web-app.md)). **Web, server and guide done**, tried in desktop Chromium only; left: the checklist "First run on each device" in [DEPLOYMENT](DEPLOYMENT.md) on the Android phone, the iPhone and the iPad, over the Tailscale address. Known unknowns: how iOS draws the status bar over the light and the dark look, whether iOS clears an unused web app's data, what Android's share sheet sends for HEIC | Every box of the checklist is ticked or has a note; the guide and the ADR are corrected where they were wrong |
| M1-18 | Safe-area insets in the viewer and the correction editor: their top bars do not yet keep clear of a notch in landscape (the shell and the capture screens do) | On the iPhone held sideways, no control of the viewer or the editor sits under the notch or the home indicator |
| M1-14 | Automatic corner detection as a suggestion in the correction editor | Corners are pre-placed correctly on most plain-background photos; always adjustable |
| M1-15 | A story can be emptied: `PUT /artworks/{id}/story` refuses a story with neither text nor recording, so the web app cannot clear one that was written by mistake (the previous version would still be kept) | Clearing a story works and keeps the revision |
| M1-16 | A full-resolution rendition of a corrected page, for deep zoom. Today a straightened page stops at the 2000 px preview, because the original is the photo before straightening | Zooming into a corrected page shows pencil lines as sharply as an uncorrected one |

### Tags (M1)

The tag system is built on both sides: filter by several tags, the drawings without tags, group by tag, select and tag in bulk, the Tags page with rename, colour, cover, merge and delete. Left:

| ID | Goal | Done when |
|---|---|---|
| M1-17 | Tags on the real devices: long press to select on the iPad and the phone (iOS Safari has its own long-press behaviour for links and images), the tag sheet with the on-screen keyboard open, the filter bar on the phone | The family has tagged a batch on the iPad without a workaround; what was awkward is fixed or written down |
| M1-18 | Moving many drawings to the trash is one request per drawing. Fine for dozens; a single bulk request would be kinder for hundreds | Trashing 300 selected drawings is one request, all or nothing |
| M1-19 | Labels are compared trimmed and lower-cased, not Unicode-normalised: the same word typed as composed and as decomposed characters would be two tags. Not seen from the family's keyboards yet | Decide from real labels: normalise (NFC) on the way in, or leave |

## On hold

Worlds and Exhibitions (the M2 and M3 of the first concept) are on hold and have no tickets: they are to be designed from real use of the Studio. See [ROADMAP](ROADMAP.md#on-hold-worlds-and-exhibitions).

## Later, after real use (coarse)

- Full-text search.
- Timeline by year and by age; then-and-now comparison.
- Scheduled backup with integrity report.
- Offline capture queue on the phone: photos taken while the home server is out of reach are kept on the device and sent when it answers. The service worker and the "can't reach the studio" state are in place (ADR 0013); this adds durable storage of the photos and its failure cases.
