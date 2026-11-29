# Domain model

A small relational model in SQLite. A work is modelled independently of its files. Tables are created in the milestone that first needs them; identities, provenance and the media rules are fixed from M0.

## Entities

| Entity | From | Responsibility and main attributes |
|---|---|---|
| Library | M0 | One row. Stable library ID, name, schema version. The export boundary. |
| Profile | M0 | A person who uses the app and may author works. Display name, kind (`child` / `adult`), optional birth date, avatar, optional PIN hash (adults). |
| Artwork | M0 | One creative work. Artist profile, title, origin (`paper` / `digital` / `mixed`), creation date + precision, medium, state (`in_progress` / `finished`), cover page, physical location and size of the paper original, trashed-at. |
| Page | M0 | An ordered part of an artwork: a sheet, a side, a sketchbook spread, a comic page. Position, optional label, correction recipe. A single drawing has one page. |
| MediaAsset | M0 | An imported file. Owner (page or artwork), role, SHA-256, MIME type, size, original file name, capture metadata as imported, imported-by, imported-at. |
| Story | M1 | The author's words about a target (artwork; later lore entity). Author profile, text and/or audio asset. Edits keep the previous version. |
| Comment | M1 | A remark by any profile on an artwork. Never shown as the artist's voice. |
| Favorite | M1 | (profile, artwork). Each profile has its own. |
| Tag, ArtworkTag | M1 | Free labels. The link records its source and whether it is confirmed. |
| Series, SeriesItem | M2 | A named, ordered run of artworks. Membership does not copy files. |
| LoreEntity | M2 | A character, place, world or thing. Name, aliases, summary, portrait, optional parent (a character or place belongs to a world). |
| Appearance | M2 | A lore entity appears in an artwork (optionally a page). Role: `appears` or `reference` (reference sheet). |
| ArtworkLink | M2 | Typed link between two artworks: `redraw_of`, `continues`, `inspired_by`. |
| Exhibition | M3 | Curator profile, title, introduction, cover, state (`draft` / `open`), opening date. |
| ExhibitionItem | M3 | Ordered artwork (optionally a page) in an exhibition, with wall text and an audio-guide asset. |

### Media roles

`original` (photo or scan of paper), `render` (exported image of a digital work), `native_source` (project file, kept as opaque bytes), `timelapse`, `audio`.

Thumbnails, previews and straightened images are **not** entities. They are derivatives: computed from an asset and a recipe, stored in a cache, safe to delete, never exported.

### Correction recipe

Straightening and cropping are stored on the page as data: four corner points in original pixel coordinates, a rotation in quarter turns, and a recipe version. The corrected picture is recomputed from the original whenever needed. Changing the crop never touches imported bytes and never creates a new artwork.

## Invariants

**Identity**

- Every entity has a UUIDv7 that survives export, restore and any future sync.
- A media file is identified by its SHA-256. Equal hashes mean equal bytes, not the same work: two artworks may share an asset file, and duplicates are offered for review, never merged automatically.

**Originals**

- Imported bytes are immutable. Nothing in the system rewrites, re-encodes or strips them.
- A file is committed to the store before its database row is visible; a crash at any point leaves either both or a harmless orphan file, never a row without bytes.

**Dates**

- Creation date has a precision: `day`, `month`, `year` or `unknown`. A date is stored as the partial value plus precision; it is never padded to a fake full date in the model.
- Import time is never used as creation date. A date read from photo metadata is a suggestion until a person confirms it.
- Age at creation is derived from the artist's birth date and shown only as precisely as the date allows.

**Provenance**

- Every authored value records who supplied it and when: a profile, an import, or a suggestion.
- Suggestions never overwrite authored values. A machine suggestion also records what produced it.
- The artist's story and other people's comments are different things and are never merged or shown under the wrong name.

**Deletion**

- Deleting an artwork moves it to the trash. It leaves all views, and all its links stay intact for undo.
- Only an adult profile empties the trash. A file is removed from disk only when no artwork, in or out of the trash, refers to it.

**No judgement**

- No rating, score or ranking of works or of the artist exists anywhere in the model.

**Export**

- The export manifest is versioned. Restore validates every reference and every checksum, and refuses paths that leave the target directory.

## Deliberately absent

- `Family` / multi-tenancy: one library per server. The library ID is enough to tell exports apart.
- Sync metadata, vector clocks, change logs.
- AI-generated fields. Added in M5, if ever, as suggestions under the provenance rules above.
