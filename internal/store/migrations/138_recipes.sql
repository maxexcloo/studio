-- A model, LoRAs and settings an account saved under a name, without a prompt or seed.
CREATE TABLE recipes (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE,
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video', 'audio')),
    model TEXT NOT NULL,
    settings TEXT NOT NULL CHECK (json_valid(settings)),
    PRIMARY KEY(account_id, name)
) WITHOUT ROWID;
