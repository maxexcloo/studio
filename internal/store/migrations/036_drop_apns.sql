-- Studio no longer delivers to the iPhone app, so its registrations and their columns go.
DELETE FROM push_subscriptions WHERE provider = 'apns';
ALTER TABLE push_subscriptions DROP COLUMN environment;
ALTER TABLE push_subscriptions DROP COLUMN provider;
