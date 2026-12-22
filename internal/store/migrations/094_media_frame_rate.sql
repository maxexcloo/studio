-- A video's frames a second, kept from the first time its file is probed.
ALTER TABLE media ADD COLUMN frame_rate REAL NOT NULL DEFAULT 0;
