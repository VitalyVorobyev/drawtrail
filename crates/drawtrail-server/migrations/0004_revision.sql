-- A counter that moves whenever any replicated row changes, so a replica can ask "anything new?"
-- without the primary copying its whole database (`GET /api/sync/revision`, ADR 0012).
--
-- Triggers rather than the write paths: every insert, update and delete of a row of `library`
-- and of each content table bumps it in the same transaction as the change, including changes
-- that a future endpoint makes without knowing about the counter. `epoch` is drawn when the
-- table is created, so a library rebuilt from an export (whose counter starts again) never
-- repeats a revision a replica has seen. The counter is bookkeeping, not content: it is not
-- exported, restored or replicated.

CREATE TABLE library_revision (
    id      INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
    epoch   TEXT NOT NULL,
    counter INTEGER NOT NULL
) STRICT;

INSERT INTO library_revision (id, epoch, counter) VALUES (1, lower(hex(randomblob(16))), 0);

CREATE TRIGGER library_revision_library_insert AFTER INSERT ON "library"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_library_update AFTER UPDATE ON "library"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_library_delete AFTER DELETE ON "library"
BEGIN UPDATE library_revision SET counter = counter + 1; END;

CREATE TRIGGER library_revision_profile_insert AFTER INSERT ON "profile"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_profile_update AFTER UPDATE ON "profile"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_profile_delete AFTER DELETE ON "profile"
BEGIN UPDATE library_revision SET counter = counter + 1; END;

CREATE TRIGGER library_revision_artwork_insert AFTER INSERT ON "artwork"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_artwork_update AFTER UPDATE ON "artwork"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_artwork_delete AFTER DELETE ON "artwork"
BEGIN UPDATE library_revision SET counter = counter + 1; END;

CREATE TRIGGER library_revision_page_insert AFTER INSERT ON "page"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_page_update AFTER UPDATE ON "page"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_page_delete AFTER DELETE ON "page"
BEGIN UPDATE library_revision SET counter = counter + 1; END;

CREATE TRIGGER library_revision_media_asset_insert AFTER INSERT ON "media_asset"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_media_asset_update AFTER UPDATE ON "media_asset"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_media_asset_delete AFTER DELETE ON "media_asset"
BEGIN UPDATE library_revision SET counter = counter + 1; END;

CREATE TRIGGER library_revision_story_insert AFTER INSERT ON "story"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_story_update AFTER UPDATE ON "story"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_story_delete AFTER DELETE ON "story"
BEGIN UPDATE library_revision SET counter = counter + 1; END;

CREATE TRIGGER library_revision_story_revision_insert AFTER INSERT ON "story_revision"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_story_revision_update AFTER UPDATE ON "story_revision"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_story_revision_delete AFTER DELETE ON "story_revision"
BEGIN UPDATE library_revision SET counter = counter + 1; END;

CREATE TRIGGER library_revision_comment_insert AFTER INSERT ON "comment"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_comment_update AFTER UPDATE ON "comment"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_comment_delete AFTER DELETE ON "comment"
BEGIN UPDATE library_revision SET counter = counter + 1; END;

CREATE TRIGGER library_revision_favorite_insert AFTER INSERT ON "favorite"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_favorite_update AFTER UPDATE ON "favorite"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_favorite_delete AFTER DELETE ON "favorite"
BEGIN UPDATE library_revision SET counter = counter + 1; END;

CREATE TRIGGER library_revision_tag_insert AFTER INSERT ON "tag"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_tag_update AFTER UPDATE ON "tag"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_tag_delete AFTER DELETE ON "tag"
BEGIN UPDATE library_revision SET counter = counter + 1; END;

CREATE TRIGGER library_revision_artwork_tag_insert AFTER INSERT ON "artwork_tag"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_artwork_tag_update AFTER UPDATE ON "artwork_tag"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
CREATE TRIGGER library_revision_artwork_tag_delete AFTER DELETE ON "artwork_tag"
BEGIN UPDATE library_revision SET counter = counter + 1; END;
