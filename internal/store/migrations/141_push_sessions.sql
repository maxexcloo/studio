-- A device's notifications end with the session that turned them on. Which session that was for those
-- already on isn't known, so they are turned on again; a single-user Studio has no sign-in to end.
ALTER TABLE push_subscriptions ADD COLUMN session TEXT REFERENCES sessions(token_hash) ON DELETE CASCADE;
DELETE FROM push_subscriptions WHERE account_id NOT IN (SELECT id FROM accounts WHERE subject='local');
CREATE INDEX push_subscriptions_session ON push_subscriptions(session);
