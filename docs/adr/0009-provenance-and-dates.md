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
- **Tags** record `source` (`profile`, `import`, `suggestion`), the profile and `confirmed`. Only `profile` is written so far. A link keeps its provenance when the tag set is saved again.
- **Artworks and pages** record `updated_by` and `updated_at`.
- **Sorting by creation date** (`sort=created`): latest first by the earliest day the partial date allows; works with an unknown date follow as their own group, newest import first. The cursor carries the sort date and the ID, so paging is stable across the boundary.
