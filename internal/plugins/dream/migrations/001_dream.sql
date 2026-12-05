CREATE TABLE dream_accounts (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    paused INTEGER NOT NULL DEFAULT 1,
    format TEXT NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'paused',
    error TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE dream_cards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    format TEXT NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    prompt TEXT NOT NULL,
    reason TEXT NOT NULL,
    source_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    parent_card INTEGER REFERENCES dream_cards(id) ON DELETE SET NULL,
    verdict TEXT NOT NULL DEFAULT '',
    rating_id INTEGER REFERENCES taste_ratings(id) ON DELETE SET NULL,
    error TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    decided_at INTEGER
);
CREATE INDEX dream_cards_feed ON dream_cards(account_id,status,id);
CREATE TABLE dream_jobs (
    card_id INTEGER NOT NULL REFERENCES dream_cards(id) ON DELETE CASCADE,
    job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
    active INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX dream_jobs_card ON dream_jobs(card_id,job_id);
CREATE TABLE dream_quota (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    kind TEXT NOT NULL,
    extra INTEGER NOT NULL,
    PRIMARY KEY(account_id,day,kind)
);
CREATE VIEW dream_legacy_history AS
SELECT h.account_id,h.source_key,h.kind,h.value,m.id AS media_id
FROM legacy_import_records h LEFT JOIN media m
ON h.kind='dream-item' AND m.legacy_key=substr(h.source_key,9) AND m.account_id=h.account_id
WHERE h.kind IN ('dream','dream-item');
