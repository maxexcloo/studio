-- The native app's devices register with Apple's sandbox or production; a browser's has neither.
ALTER TABLE push_subscriptions ADD COLUMN environment TEXT CHECK (environment IN ('sandbox', 'production'));
