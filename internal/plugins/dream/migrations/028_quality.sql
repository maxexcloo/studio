-- Dream's own check of each image it made, each mark from 1 (ruined) to 10 (faultless). The model,
-- settings, LoRAs and prompt that made the image stay on its media row.
CREATE TABLE dream_quality (
    media_id INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
    artefacts INTEGER,
    anatomy INTEGER,
    lettering INTEGER,
    sharpness INTEGER,
    composition INTEGER,
    adherence INTEGER,
    note TEXT NOT NULL DEFAULT '',
    -- Failed checks, when the next may run, and when the check was made.
    attempts INTEGER NOT NULL DEFAULT 0,
    due INTEGER,
    scored_at INTEGER
);
