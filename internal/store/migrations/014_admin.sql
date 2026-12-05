CREATE TABLE usage_statistics (
    day INTEGER NOT NULL,
    action TEXT NOT NULL,
    surface TEXT NOT NULL,
    outcome TEXT NOT NULL,
    wait TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (day, action, surface, outcome, wait)
);

CREATE TABLE studio_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL CHECK (json_valid(value))
);

-- Bytes an item's original and thumbnail take; NULL until measured.
ALTER TABLE media ADD COLUMN bytes INTEGER;
CREATE INDEX media_unmeasured ON media(id) WHERE bytes IS NULL;
