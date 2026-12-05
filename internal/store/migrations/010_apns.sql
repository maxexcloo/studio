ALTER TABLE push_subscriptions ADD COLUMN provider TEXT NOT NULL DEFAULT 'web'
    CHECK (provider IN ('web', 'apns'));
ALTER TABLE push_preferences ADD COLUMN unread INTEGER NOT NULL DEFAULT 0;
