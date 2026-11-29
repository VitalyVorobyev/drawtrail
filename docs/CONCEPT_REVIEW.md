# Concept review

Date: 2026-11-29. Reviews the original concept (five docs from a first brainstorm) and records what was changed and why. The corrected concept lives in [PRODUCT.md](PRODUCT.md); this file is the reasoning.

## Who it is really for

The original concept pictured a small child whose parent documents the drawings. The actual artist is 10–13, reads and types on his own, and draws well. That changes the product:

- He is the primary user and the owner of the library. A parent helps and takes part.
- He needs a studio and a lore book, not a baby album: sketchbooks, series, comics, character sheets, work in progress.
- The app has to be something he opens without being asked. If only the parent opens it, it has failed.

## What was wrong

| # | Problem in the original docs | Correction |
|---|---|---|
| 1 | Docs contradicted each other: native SwiftUI, then an appended switch to a Rust server; the roadmap still said "select the platform" and planned device sync. | One architecture, recorded in ADRs 0001–0002. |
| 2 | The roadmap built a complete parent-run archive first (M1) and left everything creative to M2. That is the boring file archive. | Worlds (M2) and Exhibitions (M3) are the product. M1 is cut to what they need, plus backup. |
| 3 | Designed for a small child: "parent captures, child picks favourites", self-assessment ratings, "calm museum". | Studio / Worlds / Exhibitions, run by him. Ratings dropped: they feel like school. |
| 4 | No multi-page works. A sketchbook, a comic, or the back of a sheet had no place. | `Artwork` has ordered `Page`s. |
| 5 | `Annotation` mixed story, comment and self-assessment. | Separate `Story` and `Comment`. |
| 6 | `Artist` doubled as "who is using the app". | `Profile` is both; a parent can be an artist too. |
| 7 | Exhibitions were plain collections. | `Exhibition` has order, wall text and an audio guide per item. |
| 8 | Deletion of irreplaceable originals with no undo. | Trash with a retention period; only a parent empties it. |
| 9 | Capture was one bullet point, yet it is where every analog gets complaints (glare, skewed pages, colour cast). | Capture gets its own flow, a four-corner editor and a server-side warp; see [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md). |
| 10 | "HTTPS even at home" with no plan. Audio recording and installing the web app on a phone need a secure context. | ADR 0007 (proposed; needs agreement because it involves Tailscale). |
| 11 | "Authentication and separate identities" for one family. | Profile picker and an optional parent PIN. The network is the trust boundary. |
| 12 | "Automated snapshots", no restore drill, no second copy. The Mac mini is the only copy and his daily computer. | ADR 0008: export and restore ship in M1, before the library holds anything irreplaceable. |
| 13 | "Offline usability" cannot mean the same thing with a home server. | Redefined: no internet needed, ever. Devices must reach the Mac mini. |
| 14 | Speculative scope: `Family` multi-tenancy, CloudKit, Docker, willingness-to-pay metrics, AI inside the first milestones. | Removed or moved to M5. |

## Existing analogs

Researched 2026-11-29. Store privacy labels are self-declared; older prices may be stale.

### Kids-art archives

| Product | What it is | Privacy and export | Good at | Weak at |
|---|---|---|---|---|
| ArtKeep (iOS, v1.0 Dec 2025) | Scanner and gallery; 20 scans free, then $24.99/yr or $79.99 lifetime | "100% offline", no account; bulk export is paid | Edge detection, batch scan, voice notes, PDF books, slideshow | Single developer, iOS only, no provenance, nothing creative on top |
| Keepy | iOS/Android archive; 20 items/month free | Cloud account; labels list photos, audio, contacts, location | Voice or video story per piece, grandparents as "fans", books with QR codes that play the story | Upload caps, updates that broke cropping, cloud lock-in |
| Artkive | App plus mail-in box that becomes a book | Cloud account, advertising data; paywall after 3 months / 40 images | Done-for-you photography and books | Reports of photos deleted after cancelling; one-by-one download |
| Plum Print, Scribble, Scribbly | Mail-in or snap-to-book services | Cloud | Printed books, background removal | A sales funnel for books, not a living archive |

### Generic tools people use instead

| Product | Why it is not enough |
|---|---|
| Immich, PhotoPrism | Durable and self-hosted, but a photo is just a photo: no artwork identity, pages, stories or characters. |
| Apple Photos shared albums | Easy; Apple-only, export loses metadata. |
| Day One | Good for stories; every drawing becomes one more journal entry. |
| Tropy, digiKam | Strong metadata, built for researchers and photographers. Nothing a child opens voluntarily. |

### Creative products

| Product | Note |
|---|---|
| AI animators (Meta Animated Drawings and 2025–26 apps) | One-tap wow. Upload children's drawings to the cloud, replace the child's work instead of building on it, novelty fades. Meta's repository is archived. |
| Budsies | Drawing to plush. Loved, expensive, one-off. |
| Seesaw, Artsonia | School portfolios; access depends on the school. |
| Prompt and draw-together apps | Daily prompts, shared canvases. None designed around an existing body of work. |

### The gap

No product combines: family-owned storage with no account, open export of originals plus metadata, a stable identity per physical work, approximate dates, child/parent/AI provenance, and a creative layer on top (characters, worlds, curated shows). ArtKeep is nearest on privacy, Keepy nearest on stories. Neither has a creative layer, and for a 10–13-year-old that layer is the product.

Worldbuilding tools for writers (World Anvil, Campfire and similar) are the nearest relatives of the Worlds space. They were not researched in depth; they are text-first, cloud-hosted and aimed at adults. Worth a look before M2 for interaction ideas.

### Borrow

- Edge detection and auto-crop; batch capture.
- A voice story per piece.
- Exhibition slideshow.
- QR code in a printed book that plays the story.
- Read-only access for grandparents.

### Reject

- Streaks, scores, badges for volume, push reminders. Studies of children's apps find manipulative design in most of them; streaks are the standard example.
- AI that "improves", restyles or animates his drawings.
- Any upload of his images, voice or name to a third party.

## Failure modes seen in analogs, and the answer here

| Failure | Answer |
|---|---|
| Company shuts down or migrates, data lost | Data is plain files plus SQLite on a family machine; versioned open export. |
| Subscription lock-in, export behind a paywall | No accounts, no payments; export is a core feature tested in CI. |
| Upload friction: forced captions, caps | Capture needs one tap to save; every field is optional and editable later. |
| Capture quality | Four-corner correction, original always kept, correction is a stored recipe that can be redone. |

## Sources

- https://apps.apple.com/app/id6756489460 (ArtKeep) · https://apps.apple.com/us/app/-/id647088205 (Keepy)
- https://apps.apple.com/us/app/artkive-save-kids-art/id549980508 · https://artkiveapp.com/
- https://apps.apple.com/app/id6757847767 (Scribbly) · https://thetoyinsider.com/scribble-app
- https://github.com/facebookresearch/AnimatedDrawings
- https://immich.app/blog/v2.0.0-release · https://docs.photoprism.app/release-notes/ · https://docs.tropy.org/other-features/export
- https://help.seesaw.me/hc/en-us/articles/115003658503 · https://www.artsonia.com/privacy/center.asp
- https://michiganmedicine.org/health-lab/design-tricks-commonly-used-monetize-young-childrens-app-use · https://arxiv.org/abs/2512.17819v1
- https://webkit.org/blog/14403/updates-to-storage-policy/ · https://caniuse.com/native-filesystem-api
