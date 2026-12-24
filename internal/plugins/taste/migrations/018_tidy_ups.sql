-- Taste suggests tidy-ups of its own lists. Each waits for a press; a refused one comes back only
-- once its evidence doubles, so refused ones are kept.
CREATE TABLE taste_suggestions (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('always', 'never', 'loosen', 'generalise', 'remove')),
    key TEXT NOT NULL,
    title TEXT NOT NULL,
    why TEXT NOT NULL,
    change TEXT NOT NULL CHECK (json_valid(change)),
    evidence INTEGER NOT NULL,
    preview INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'refused')),
    created_at INTEGER NOT NULL,
    decided_at INTEGER
);
CREATE INDEX taste_suggestions_account ON taste_suggestions(account_id, status);

-- When Taste last looked for tidy-ups, and when it first saw each entry, so one just added is never
-- called unmatched.
CREATE TABLE taste_tidy_runs (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    ran_at INTEGER NOT NULL
);
CREATE TABLE taste_seen (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    seen_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, key)
) WITHOUT ROWID;

-- A requested phrase that means the same as one already learnt, or as one of the person's own
-- entries, counts towards that one instead of being learnt beside it.
CREATE TABLE taste_ask_aliases (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    into_key TEXT NOT NULL,
    PRIMARY KEY (account_id, kind, key)
) WITHOUT ROWID;
