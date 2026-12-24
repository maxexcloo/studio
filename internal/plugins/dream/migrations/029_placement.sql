-- How naturally the image's people rest on, in and beside things, from 1 to 10, and what was wrong
-- with it when it marked poorly. Images checked before this have neither.
ALTER TABLE dream_quality ADD COLUMN placement INTEGER;
ALTER TABLE dream_quality ADD COLUMN placement_fault TEXT NOT NULL DEFAULT '';
