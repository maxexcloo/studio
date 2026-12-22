-- Whether a video plays everywhere as it is, kept from the first time its file is probed, so
-- making display copies probes it once rather than at every start.
ALTER TABLE media ADD COLUMN plays INTEGER NOT NULL DEFAULT 0 CHECK (plays IN (0, 1));
