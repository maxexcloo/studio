-- A day of usage is an epoch day, as usage statistics name theirs.
CREATE TABLE cloud_usage_new (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    day INTEGER NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY (account_id,day)
);
INSERT INTO cloud_usage_new SELECT account_id, unixepoch(day) / 86400, count FROM cloud_usage;
DROP TABLE cloud_usage;
ALTER TABLE cloud_usage_new RENAME TO cloud_usage;
