-- Accounts deleted from here on, whose own rows go with everything they held. The hash of the sign-in
-- identity stays to keep single sign-on from letting the person straight back in, and account_id only
-- until the erasing finishes, so a start after a crash resumes it. Accounts removed earlier aren't here
-- and nothing touches them.
CREATE TABLE deleted_accounts (
    subject_hash TEXT PRIMARY KEY,
    account_id INTEGER UNIQUE
);
