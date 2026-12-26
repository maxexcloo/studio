-- migration: 001_usage.sql
CREATE TABLE cloud_usage (
	account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
	day TEXT NOT NULL,
	count INTEGER NOT NULL,
	PRIMARY KEY (account_id,day)
);
-- migration: 002_quota.sql
CREATE TABLE cloud_quota (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    extra INTEGER NOT NULL,
    PRIMARY KEY(account_id,day)
);
-- migration: 003_drop_quota.sql
DROP TABLE cloud_quota;
-- migration: 004_epoch_day.sql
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
-- migration: 005_measure_sizes.sql
-- Cloud results recorded the size asked for, not the file's; a zero size is measured from the file at start.
UPDATE media SET width = 0, height = 0 WHERE model LIKE 'grok-imagine-%';
-- migration: 006_drop_usage.sql
-- Studio no longer limits cloud generations per day; the provider's quota holds them.
DROP TABLE cloud_usage;
