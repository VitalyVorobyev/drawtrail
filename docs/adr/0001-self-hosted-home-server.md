# 0001 — Self-hosted home server with a web client

- Status: Accepted
- Date: 2026-11-29
- Amended by 0014: the server is the parent's MacBook, not the Mac mini; the capture queue is on the device and is no longer M4

## Context

The family uses an iPhone (capture), an iPad, a MacBook and a Mac mini that is also the artist's workstation. The first concept proposed native Apple apps with later sync, then switched to a home server without removing the first proposal. The archive has to stay readable for a decade and be shared by all devices.

Alternatives considered:

- **Browser-only app with local storage.** No setup, but iOS may evict browser storage, Safari has no folder access, and sharing between devices means building sync.
- **Native apps with sync.** Best capture, highest cost, sync is a project of its own.
- **Desktop app (Tauri).** Good on the Mac; the phone still needs another path, and Tauri on iOS is immature.

## Decision

One server process on the Mac mini (*amended by 0014: the parent's MacBook*) owns the library. Every device uses a web app served by it. There is one copy of the data and no sync.

## Consequences

- The Mac mini must be on for anyone to use the app.
- "Offline" means "no internet needed". A device that cannot reach the Mac mini cannot use the app; a capture queue for that case comes in M4 (*amended by 0014: built. A device that has reached the server once opens without it, and what is added waits in an outbox on the device until the server answers; the library itself still needs the server*).
- Phone capture goes through the browser, which is good enough for full-resolution photos but gives no live edge detection.
- The Mac mini is a single point of failure, so backup is a first-class feature (ADR 0008).
- A native capture companion remains possible later; it would be another client of the same API.
