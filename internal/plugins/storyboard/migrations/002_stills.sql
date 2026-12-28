-- The shape every still and clip shares, and the image model picked for the stills, empty on Automatic.
ALTER TABLE storyboards ADD COLUMN aspect TEXT NOT NULL DEFAULT '16:9';
ALTER TABLE storyboards ADD COLUMN image_model TEXT NOT NULL DEFAULT '';

-- The steps that led to a shot's words, which its still's Prompt History starts from.
ALTER TABLE storyboard_shots ADD COLUMN history TEXT NOT NULL DEFAULT '[]';

-- A shot's still is what still_job, the first of its retries, made; until it makes one, still. A
-- stale still was made before its shot last changed. approved is the picture that was approved, so
-- another in its place isn't.
ALTER TABLE storyboard_shots ADD COLUMN still INTEGER REFERENCES media(id) ON DELETE SET NULL;
ALTER TABLE storyboard_shots ADD COLUMN still_job INTEGER REFERENCES jobs(id) ON DELETE SET NULL;
ALTER TABLE storyboard_shots ADD COLUMN stale INTEGER NOT NULL DEFAULT 0;
ALTER TABLE storyboard_shots ADD COLUMN approved INTEGER REFERENCES media(id) ON DELETE SET NULL;
CREATE INDEX storyboard_shots_still ON storyboard_shots(still) WHERE still IS NOT NULL;
CREATE INDEX storyboard_shots_still_job ON storyboard_shots(still_job) WHERE still_job IS NOT NULL;
CREATE INDEX storyboard_shots_approved ON storyboard_shots(approved) WHERE approved IS NOT NULL;
