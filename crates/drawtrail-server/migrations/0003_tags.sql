-- Tags become the family's grouping tool: a colour from a fixed palette and a chosen cover.

-- A palette key (`red`, `orange`, …); the API knows the set. NULL: no colour.
ALTER TABLE tag ADD COLUMN color TEXT;
-- The work that represents the tag; NULL lets the most recently added tagged work stand in.
ALTER TABLE tag ADD COLUMN cover_artwork_id TEXT REFERENCES artwork (id);
