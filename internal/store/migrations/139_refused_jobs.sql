-- The turn of the conversation a job was asked for in, and whether the adults-only check refused it as it ran.
ALTER TABLE jobs ADD COLUMN turn TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN refused INTEGER NOT NULL DEFAULT 0 CHECK (refused IN (0, 1));
