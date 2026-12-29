-- The fewest pixels an image model draws well at, from its card's metadata, which `card` (its
-- capabilities alone) leaves out; 0 where it states none. Studio fills it as it lists the models.
ALTER TABLE model_capabilities ADD COLUMN min_pixels INTEGER NOT NULL DEFAULT 0;
