-- Whether a media verdict teaches Taste (Dream likes when Dream taste is off stay out of Taste).
ALTER TABLE media_verdicts ADD COLUMN teaches INTEGER NOT NULL DEFAULT 1;
