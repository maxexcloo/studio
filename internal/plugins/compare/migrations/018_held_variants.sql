-- A held variant waits for the person to choose which models a comparison continues with; it has no job.
ALTER TABLE comparison_variants ADD COLUMN held INTEGER NOT NULL DEFAULT 0 CHECK (held IN (0, 1));
