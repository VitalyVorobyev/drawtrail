# 0009 — Provenance and approximate dates

- Status: Accepted
- Date: 2026-11-29

## Context

Years later, the value of the archive depends on knowing whose words these are and when a drawing was really made. Most of the backlog has no reliable date; a photo's timestamp says when it was photographed.

## Decision

**Provenance**

- Each authored value records its source: a profile, an import, or a suggestion, with a time.
- The artist's story and other people's comments are separate entities.
- A suggestion never replaces an authored value. Accepting one makes the accepting profile the author and keeps the origin.
- Edits to stories keep the previous version.

**Dates**

- Creation date is a partial date with a precision: day, month, year or unknown.
- Import time is never used as creation date. A date from photo metadata is offered as a suggestion.
- Sorting uses the earliest moment the partial date allows, with unknown dates grouped separately rather than placed at a made-up position.
- Age is derived from birth date and creation date, shown only as finely as the precision supports.

## Consequences

- Provenance is a few columns per table, not an event log. Full history exists only where it matters (stories).
- Views and filters must handle "unknown" as a normal case from the first screen.
- Seasons ("summer 2024") are entered as a month-precision or year-precision date in M1; a richer vocabulary can be added if it proves needed.

## Outcome (M1, server)

- **Stories.** One story per artwork. Each save that changes it moves the previous version, with its author and time, to `story_revision`; the story's `author_id` is whoever wrote the current version. Stories are not deleted through the API.
- **Comments** are a separate table and a separate field of the artwork; only the author deletes one.
- **Tags** record `source` (`profile`, `import`, `suggestion`), the profile and `confirmed`. Only `profile` is written so far. A link keeps its provenance when the tag set is saved again, when the tag is put on the artwork again in bulk, when the tag is renamed, and when another tag is merged into its tag; a link moved by a merge keeps who made it and when. Bulk tagging records the acting profile on the links it creates.
- **Artworks and pages** record `updated_by` and `updated_at`.
- **Sorting by creation date** (`sort=created`): latest first by the earliest day the partial date allows; works with an unknown date follow as their own group, newest import first. The cursor carries the sort date and the ID, so paging is stable across the boundary.

## Outcome (M1, web)

- **Who writes the story.** The API takes a story from any profile and records the author. The rule is the web app's: the work's artist writes it; a grown-up may write it down for them and is told, before saving, that it will say "written down by"; other children read it. A story whose author is not the artist is shown as written down by that person.
- **Comments** are their own section with their own look, under the details; the story is the first thing beside the drawing.
- **Entering a date.** Three optional parts (day, month, year) and "I don't know" as an answer of equal rank. What is stored is exactly what was filled in: a year alone is year precision, never padded to a day. Seasons are entered as a month or a year, as decided above.
- **Age** is shown as one number for a full date and as "8 or 9" for a month or a year that spans a birthday.
- **Unknown dates** are a headed group of their own at the end of the wall when it is sorted by date made.
- **Duplicates** found on import are flagged and both copies kept; moving the new copy to the trash is offered, never done by itself.

## Amendment (2026-12-19): Photo EXIF capture date on import

The family agreed to automatically fill `artwork.created_date` (`day` precision) from a photo's embedded EXIF capture timestamp on import, because most photos of drawings are taken the day the drawing is made.

- **Source priority:** `DateTimeOriginal` (`0x9003`), then `DateTimeDigitized` (`0x9004`), then `DateTime` (`0x0132`). Both little-endian (`II`) and big-endian (`MM`) TIFF byte orders and HEIF `Exif` items are supported without modifying original bytes or adding crate dependencies.
- **Provenance:** the extracted value is stored in `media_asset.capture_metadata` as JSON (`{ "source": "exif", "date": "YYYY-MM-DD", "taken_at": "..." }`).
- **Import time is never used:** images without valid EXIF capture metadata (including zero/impossible dates such as `0000:00:00 00:00:00`) stay `unknown`.
- **Always editable:** the auto-filled date can be changed or cleared back to `unknown` at any time.
- **Backfill:** `drawtrail-server backfill-dates` reads EXIF from untouched originals for existing assets missing `capture_metadata` and dates artworks still marked `unknown`, never overwriting an existing date.
