-- Local sign-in's password for an account, as a bcrypt hash; NULL for single sign-on accounts.
ALTER TABLE accounts ADD COLUMN password_hash TEXT;
