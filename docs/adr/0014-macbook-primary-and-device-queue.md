# 0014 — The parent's MacBook is the primary; pictures queue on the device

- Status: Accepted
- Date: 2026-12-13
- Amends: 0001 (which put the server on the Mac mini), 0012 (which made the MacBook the replica), 0013 (which handed shared files over in Cache Storage)

## Context

Nothing has been installed on the family's machines yet. The first plan made the Mac mini the always-on primary and the MacBook a read-only replica. That plan assumed the son is the main user. For now the parent is: the parent captures, imports the backlog and sorts, mostly from the MacBook and an iPhone. The son still edits, from the Mac mini and an Android phone.

A laptop is often asleep or off the network. A phone that tries to upload at that moment fails, and the picture must not be lost or sent twice. iOS web apps also have no share target, so the Photos share sheet cannot reach DrawTrail the way Android's can.

Alternatives considered:

- **Keep the Mac mini as primary.** Best uptime, but it is the son's computer and not where the parent works; it would be the first thing to install for someone who will not sit at it.
- **Two writable copies with sync.** Rejected again: conflict handling for every entity (ADR 0012).
- **A native iPhone app.** A second codebase and app-store distribution (ADR 0001, 0013).

## Decision

- **The primary is the parent's MacBook.** It holds the one writable library, installed with `scripts/install.sh`, listening on loopback, with Tailscale Serve in front (ADR 0007). Every other device reaches it at its Tailscale address.
- **The Mac mini works in two ways at once.**
  - The son's everyday app there is the live studio at the MacBook's Tailscale address, installed as a desktop web app (Chrome "Install", Safari "Add to Dock"). He can edit from it.
  - It also runs the read-only replica role (ADR 0012) as a background second copy: a backup, and browsable at `http://127.0.0.1:4780` when the MacBook is asleep. The copy's banner links to the live studio. The live app's "can't reach the studio" screen offers the copy on this Mac.
  - There is one writable library and no two-way sync.
- **Phones.** The parent's iPhone and the son's Android phone use the installed web app (ADR 0013). On the iPhone an **iOS Shortcut** appears in the Photos share sheet as "Add to DrawTrail". It sends each picture to `POST /api/artworks` as a multipart form with `file`, `artist_id` and `on_duplicate=skip`, and the header `X-Drawtrail-Profile` with the profile that adds them, so the importer is recorded. This is the share path iOS web apps lack. It does not queue: with the server out of reach it fails, and the picture stays in Photos. No native apps.
- **An upload queue on the device** (built). Pictures captured, picked, shared or added as pages in the web app are first stored on the device (IndexedDB) and sent when the server answers. The queue replaces the Cache Storage hand-off of shared files in ADR 0013.
  - The bytes are stored, unchanged, before any send, and the entry is removed only after a 2xx. Records and bytes are kept in separate stores, the bytes as an `ArrayBuffer` (some WebKit versions lost the contents of stored blobs).
  - One engine sends everything: a few at a time, the pages of a work in order and only after the work exists. Pages pointed at a new work and the removal of the work's entry are one transaction. Retries after growing pauses, and at once when the network, the app or the server comes back.
  - Works and pages are both sent with `on_duplicate=skip`, so a retry after a lost answer adds nothing twice; the server dedupes pages by bytes within the same work.
  - A 4xx, a picture the device can no longer read, or five server errors stop an item until a person retries or removes it; the others go on.
  - One tab sends (Web Locks); the others add and watch. Nothing is sent to a read-only copy.
  - Out of space or no IndexedDB (some private modes): the queue lives in memory and the app says plainly that the pictures are not kept. The app asks once for persistent storage (`navigator.storage.persist()`).
  - The shell shows "N waiting to be sent" and a list with each item's state, retry and remove.
  - Each device has a default artist for what it adds, by default the first child. "Set up this device" (`/setup`) changes it and shows the address, artist ID and profile ID the Shortcut needs.
  - A device that has reached the server once starts from a cached profile list while it is out of reach.
- **Server rules that make retries safe** (built):
  - `POST /api/artworks` accepts `on_duplicate=skip`: when the same bytes are already a page image (`original` or `render`) of a work outside the trash by that artist, the answer is `200` with that work (the oldest) and nothing new is created. Racing retries make one work.
  - `POST /api/artworks/{id}/pages` accepts `on_duplicate=skip` too: when a page of that work already has the bytes, the answer is `200` with the work and no page is added.
  - A write with a foreign `Origin` header is refused (`403 foreign_origin`), so a web page on another site cannot write to the library through a family member's browser.
  - Every request must name a host the server answers to (`403 host_not_allowed`), which stops DNS rebinding (ADR 0007).
  - The replica snapshot carries no PIN hashes. PINs stay on the primary.
  - A replica skips the snapshot when nothing changed on the primary (`GET /api/sync/revision`, ADR 0012).
  - The server writes one log line per request: method, route pattern, status, duration and request size, never names, titles, contents or query strings.

## Consequences

- The MacBook must be awake and on the tailnet for anything to be written. With the lid closed nothing can be edited, on the mini or elsewhere. The queue covers adding from phones only. This is the weakness of the choice. If it hurts in practice, swap the roles so the Mac mini is the primary; the swap procedure in [DEPLOYMENT](../DEPLOYMENT.md) stays valid in both directions.
- The family sees the MacBook as one address; the mini is a second copy, not a second server.
- A queued picture waits on the device, not in the library. If the browser evicts site data first (storage pressure; iOS can evict even a home-screen app's data), it is gone; the original is still in the phone's gallery.
- The web app cannot add the very same photo twice to one work: the second is taken for a retry. Rare enough to accept.
- `on_duplicate=skip` makes a retry, a re-run of the Shortcut and a second tap harmless. It matches by bytes and artist, so the same picture added for another artist is a new work.
- Removing PIN hashes from the snapshot means a replica promoted to primary has profiles without PINs; they are set again, as after a restore (ADR 0008).
- The Shortcut is built by hand on the iPhone from [DEPLOYMENT](../DEPLOYMENT.md). iOS may change its actions; the guide is the record.
- Tried in desktop Chromium against a real server (studio down, back up, lost answers, reloads): one work per picture, no page twice. Not tried: the Shortcut on a real iPhone, IndexedDB persistence and storage limits on iOS, and the queue under a closed lid. They are in the backlog and the first-run checklist.
