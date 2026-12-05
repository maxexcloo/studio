ALTER TABLE media ADD COLUMN legacy_hash TEXT;
CREATE TABLE legacy_hashes (
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    hash TEXT NOT NULL,
    PRIMARY KEY (kind, key)
);
