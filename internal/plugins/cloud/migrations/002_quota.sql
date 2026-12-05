CREATE TABLE cloud_quota (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    extra INTEGER NOT NULL,
    PRIMARY KEY(account_id,day)
);
