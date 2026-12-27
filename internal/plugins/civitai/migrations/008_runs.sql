-- A run waiting for the LoRAs it needs to install, queued once they all have. Request is Studio's job
-- request and LoRAs those still to join it; error is why it can't be queued.
CREATE TABLE civitai_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    model TEXT NOT NULL,
    request TEXT NOT NULL,
    loras TEXT NOT NULL,
    error TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
);
CREATE INDEX civitai_runs_account ON civitai_runs(account_id);
