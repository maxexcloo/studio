ALTER TABLE accounts ADD COLUMN legacy_id TEXT;
CREATE UNIQUE INDEX accounts_legacy ON accounts(legacy_id);
ALTER TABLE media ADD COLUMN legacy_key TEXT;
CREATE UNIQUE INDEX media_legacy ON media(legacy_key);

CREATE TABLE legacy_import_records (
    source_key TEXT PRIMARY KEY,
    account_id INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    value TEXT NOT NULL CHECK (json_valid(value))
);
CREATE INDEX legacy_records_account ON legacy_import_records(account_id,kind);
