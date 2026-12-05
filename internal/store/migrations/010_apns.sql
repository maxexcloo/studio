ALTER TABLE push_subscriptions ADD COLUMN provider TEXT NOT NULL DEFAULT 'web'
    CHECK (provider IN ('web', 'apns'));
