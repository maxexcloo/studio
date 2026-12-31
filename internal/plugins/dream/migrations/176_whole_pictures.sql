-- Whether a picture of a character shows them as its card asks, none until a vision model has looked,
-- and what is plainly wrong where it doesn't.
ALTER TABLE dream_quality ADD COLUMN whole INTEGER;
ALTER TABLE dream_quality ADD COLUMN fault TEXT NOT NULL DEFAULT '';

-- A job whose result was plainly wrong and is made again, which alone counts towards the day's limit.
ALTER TABLE dream_jobs ADD COLUMN remade INTEGER NOT NULL DEFAULT 0;
