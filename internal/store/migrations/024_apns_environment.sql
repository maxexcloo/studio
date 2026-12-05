-- The APNs environment each iPhone registration's token belongs to. Registrations from before it
-- named none, so they go; the app registers its token again at launch.
DELETE FROM push_subscriptions WHERE provider = 'apns';
ALTER TABLE push_subscriptions ADD COLUMN environment TEXT CHECK (environment IN ('sandbox', 'production'));
