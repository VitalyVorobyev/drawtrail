-- Core tables for M0: library, profile, artwork, page, media_asset.
-- IDs are UUIDv7 stored as text. Timestamps are UTC, RFC 3339, millisecond precision.

CREATE TABLE library (
    id             TEXT PRIMARY KEY NOT NULL,
    name           TEXT NOT NULL,
    schema_version INTEGER NOT NULL,
    created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    -- Exactly one library per database.
    singleton      INTEGER NOT NULL DEFAULT 1 UNIQUE CHECK (singleton = 1)
) STRICT;

CREATE TABLE profile (
    id           TEXT PRIMARY KEY NOT NULL,
    display_name TEXT NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('child', 'adult')),
    birth_date   TEXT,
    created_by   TEXT REFERENCES profile (id),
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE TABLE artwork (
    id                     TEXT PRIMARY KEY NOT NULL,
    artist_id              TEXT NOT NULL REFERENCES profile (id),
    title                  TEXT,
    origin                 TEXT NOT NULL CHECK (origin IN ('paper', 'digital', 'mixed')),
    -- Partial date: 'YYYY', 'YYYY-MM' or 'YYYY-MM-DD' according to the precision. Never padded.
    created_date           TEXT,
    created_date_precision TEXT NOT NULL DEFAULT 'unknown'
        CHECK (created_date_precision IN ('day', 'month', 'year', 'unknown')),
    medium                 TEXT,
    state                  TEXT NOT NULL DEFAULT 'finished' CHECK (state IN ('in_progress', 'finished')),
    cover_page_id          TEXT REFERENCES page (id),
    physical_location      TEXT,
    physical_width_mm      INTEGER,
    physical_height_mm     INTEGER,
    trashed_at             TEXT,
    created_by             TEXT NOT NULL REFERENCES profile (id),
    created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CHECK ((created_date_precision = 'unknown') = (created_date IS NULL))
) STRICT;

CREATE INDEX artwork_artist ON artwork (artist_id);

CREATE TABLE page (
    id         TEXT PRIMARY KEY NOT NULL,
    artwork_id TEXT NOT NULL REFERENCES artwork (id),
    position   INTEGER NOT NULL,
    label      TEXT,
    -- Correction recipe as JSON (corner points, quarter turns, recipe version). NULL means none.
    correction TEXT,
    created_by TEXT NOT NULL REFERENCES profile (id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (artwork_id, position)
) STRICT;

CREATE TABLE media_asset (
    id                TEXT PRIMARY KEY NOT NULL,
    -- Owner: exactly one of page or artwork.
    page_id           TEXT REFERENCES page (id),
    artwork_id        TEXT REFERENCES artwork (id),
    role              TEXT NOT NULL CHECK (role IN ('original', 'render', 'native_source', 'timelapse', 'audio')),
    sha256            TEXT NOT NULL CHECK (length(sha256) = 64),
    mime_type         TEXT NOT NULL,
    size_bytes        INTEGER NOT NULL,
    -- Metadata only. Never used as a path.
    original_filename TEXT,
    -- Capture metadata as imported (JSON). NULL until something reads it.
    capture_metadata  TEXT,
    -- Pixel size after applying the stored orientation. NULL when it could not be read.
    width             INTEGER,
    height            INTEGER,
    imported_by       TEXT NOT NULL REFERENCES profile (id),
    imported_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CHECK ((page_id IS NULL) <> (artwork_id IS NULL))
) STRICT;

CREATE INDEX media_asset_sha256 ON media_asset (sha256);
CREATE INDEX media_asset_page ON media_asset (page_id);
CREATE INDEX media_asset_artwork ON media_asset (artwork_id);
