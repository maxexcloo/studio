ALTER TABLE jobs ADD COLUMN group_id INTEGER;
CREATE INDEX jobs_group ON jobs(account_id, coalesce(group_id, id));

CREATE TABLE queue_group_holds (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    group_id INTEGER NOT NULL,
    PRIMARY KEY(account_id, group_id)
);

CREATE TABLE queue_hold (
    id INTEGER PRIMARY KEY CHECK(id = 1)
);
