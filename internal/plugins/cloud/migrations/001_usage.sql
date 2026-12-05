CREATE TABLE cloud_usage (
	account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
	day TEXT NOT NULL,
	count INTEGER NOT NULL,
	PRIMARY KEY (account_id,day)
);
