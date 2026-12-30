-- What a liked image or video showed when it was liked (its kind, address, prompt and LoRAs), as JSON,
-- so Dream can make something of it without asking Civitai. Empty for models and earlier likes.
ALTER TABLE civitai_bookmarks ADD COLUMN media TEXT NOT NULL DEFAULT '';
