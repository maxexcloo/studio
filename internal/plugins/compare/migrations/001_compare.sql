CREATE TABLE comparisons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    prompt TEXT NOT NULL,
    parent_id INTEGER REFERENCES comparisons(id) ON DELETE SET NULL,
    source_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    winner_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    taste_rating_id INTEGER,
    rating TEXT NOT NULL DEFAULT 'neutral',
    created_at INTEGER NOT NULL,
    archived_at INTEGER
);
CREATE INDEX comparisons_owner ON comparisons(account_id, id);
CREATE TABLE comparison_variants (
    comparison_id INTEGER NOT NULL REFERENCES comparisons(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    label TEXT NOT NULL,
    kind TEXT NOT NULL,
    model TEXT NOT NULL,
    request TEXT NOT NULL CHECK (json_valid(request)),
    job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
    PRIMARY KEY(comparison_id,position)
);
