-- Studio tables for M1: stories with revision history, comments, favourites, tags.
-- Adds the adult PIN hash and "who changed it last" to artworks and pages.

ALTER TABLE profile ADD COLUMN pin_hash TEXT;
ALTER TABLE artwork ADD COLUMN updated_by TEXT REFERENCES profile (id);
ALTER TABLE page ADD COLUMN updated_by TEXT REFERENCES profile (id);

-- The artist's own words about an artwork. One per artwork; `author_id` wrote the current version.
CREATE TABLE story (
    id             TEXT PRIMARY KEY NOT NULL,
    artwork_id     TEXT NOT NULL UNIQUE REFERENCES artwork (id),
    author_id      TEXT NOT NULL REFERENCES profile (id),
    text           TEXT,
    audio_asset_id TEXT REFERENCES media_asset (id),
    -- Version number of the current content, starting at 1.
    revision       INTEGER NOT NULL DEFAULT 1,
    created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CHECK (text IS NOT NULL OR audio_asset_id IS NOT NULL)
) STRICT;

-- Every earlier version of a story, exactly as it was (ADR 0009).
CREATE TABLE story_revision (
    story_id       TEXT NOT NULL REFERENCES story (id),
    revision       INTEGER NOT NULL,
    author_id      TEXT NOT NULL REFERENCES profile (id),
    text           TEXT,
    audio_asset_id TEXT REFERENCES media_asset (id),
    -- When this version was written.
    written_at     TEXT NOT NULL,
    PRIMARY KEY (story_id, revision)
) STRICT;

-- A remark by any profile. Never the artist's voice.
CREATE TABLE comment (
    id         TEXT PRIMARY KEY NOT NULL,
    artwork_id TEXT NOT NULL REFERENCES artwork (id),
    author_id  TEXT NOT NULL REFERENCES profile (id),
    text       TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE INDEX comment_artwork ON comment (artwork_id);

CREATE TABLE favorite (
    profile_id TEXT NOT NULL REFERENCES profile (id),
    artwork_id TEXT NOT NULL REFERENCES artwork (id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (profile_id, artwork_id)
) STRICT;

CREATE INDEX favorite_artwork ON favorite (artwork_id);

-- Free labels, shared by the family. `label_key` is the lower-cased label: one tag per spelling.
CREATE TABLE tag (
    id         TEXT PRIMARY KEY NOT NULL,
    label      TEXT NOT NULL,
    label_key  TEXT NOT NULL UNIQUE,
    created_by TEXT NOT NULL REFERENCES profile (id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

-- Provenance per ADR 0009: who or what supplied the link, and whether a person confirmed it.
CREATE TABLE artwork_tag (
    artwork_id        TEXT NOT NULL REFERENCES artwork (id),
    tag_id            TEXT NOT NULL REFERENCES tag (id),
    source            TEXT NOT NULL CHECK (source IN ('profile', 'import', 'suggestion')),
    source_profile_id TEXT REFERENCES profile (id),
    confirmed         INTEGER NOT NULL CHECK (confirmed IN (0, 1)),
    created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (artwork_id, tag_id)
) STRICT;

CREATE INDEX artwork_tag_tag ON artwork_tag (tag_id);
