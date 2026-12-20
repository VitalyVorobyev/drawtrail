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
| Story | M1 | The author's words about an artwork. Author profile, text and/or audio asset. Edits keep the previous version. |
| Comment | M1 | A remark by any profile on an artwork. Never shown as the artist's voice. |
| Favorite | M1 | (profile, artwork). Each profile has its own. |
| Tag | M1 | A free, flat label shared by the family; what it means is theirs to decide. Label as typed, its key (the label tidied and lower-cased: one tag per spelling), optional colour (a key of a fixed palette of eight, never a colour value), optional cover artwork, created-by, created-at. Lives until it is deleted, also when no artwork carries it. |
| ArtworkTag | M1 | An artwork carries a tag. Source (`profile`, `import`, `suggestion`), the profile, whether it is confirmed, when. |

### Not designed yet

The first concept listed more entities for the two spaces that are now on hold (PRODUCT): series, lore entities (characters, places, worlds), appearances of them in artworks, typed links between artworks, exhibitions and their items. None of them exists in the schema, and none is designed. They are named here only so that nobody mistakes the absence for an oversight. If those spaces come back, their model is drawn then, from how tags were used.

### Tags

- A label is stored without space around it and with single spaces inside; labels that differ only in case are the same tag. A label has at most 50 characters, an artwork at most 50 tags.
- Renaming keeps the tag's ID and links. Merging tag A into tag B moves A's links to B (an artwork that carried both keeps its link to B) and deletes A. Deleting a tag deletes its links. None of these touches an artwork.
- The count and the cover of a tag ignore artworks in the trash. Without a chosen cover, or while the chosen one is in the trash or no longer carries the tag, the most recently added artwork with the tag stands in.

### Media roles

`original` (photo or scan of paper), `render` (exported image of a digital work), `native_source` (project file, kept as opaque bytes), `timelapse`, `audio`.

Thumbnails, previews and straightened images are **not** entities. They are derivatives: computed from an asset and a recipe, stored in a cache, safe to delete, never exported.

### Correction recipe

Straightening, cropping and tone curves are stored on the page as data: four corner points in original pixel coordinates, a rotation in quarter turns, optional monotone cubic tone curves (Master RGB and R/G/B channels), and a recipe version. The corrected picture is recomputed from the original whenever needed. Changing the crop or curves never touches imported bytes and never creates a new artwork.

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
- AI-generated fields. Added later, if ever and only by agreement, as suggestions under the provenance rules above.
