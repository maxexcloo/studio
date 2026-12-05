CREATE TABLE push_subscriptions (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    label TEXT NOT NULL,
    endpoint TEXT NOT NULL UNIQUE,
    auth TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    subscribed_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, device_id)
);

CREATE TABLE push_preferences (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    job_done INTEGER NOT NULL,
    job_failed INTEGER NOT NULL,
    dream_quota INTEGER NOT NULL,
    dream_paused INTEGER NOT NULL
);
