-- The video model picked for the clips, empty on Automatic, and the clips joined in order. joining
-- says the join waits for the clips still being made; video_error is why the last one failed.
ALTER TABLE storyboards ADD COLUMN video_model TEXT NOT NULL DEFAULT '';
ALTER TABLE storyboards ADD COLUMN video INTEGER REFERENCES media(id) ON DELETE SET NULL;
ALTER TABLE storyboards ADD COLUMN joining INTEGER NOT NULL DEFAULT 0;
ALTER TABLE storyboards ADD COLUMN video_error TEXT NOT NULL DEFAULT '';
CREATE INDEX storyboards_video ON storyboards(video) WHERE video IS NOT NULL;
CREATE INDEX storyboards_joining ON storyboards(joining) WHERE joining;

-- A shot's clip, kept as its still is; clip_still is the picture it starts from, so approving
-- another puts it out of date.
ALTER TABLE storyboard_shots ADD COLUMN clip INTEGER REFERENCES media(id) ON DELETE SET NULL;
ALTER TABLE storyboard_shots ADD COLUMN clip_job INTEGER REFERENCES jobs(id) ON DELETE SET NULL;
ALTER TABLE storyboard_shots ADD COLUMN clip_still INTEGER REFERENCES media(id) ON DELETE SET NULL;
ALTER TABLE storyboard_shots ADD COLUMN clip_stale INTEGER NOT NULL DEFAULT 0;
CREATE INDEX storyboard_shots_clip ON storyboard_shots(clip) WHERE clip IS NOT NULL;
CREATE INDEX storyboard_shots_clip_job ON storyboard_shots(clip_job) WHERE clip_job IS NOT NULL;
CREATE INDEX storyboard_shots_clip_still ON storyboard_shots(clip_still) WHERE clip_still IS NOT NULL;
