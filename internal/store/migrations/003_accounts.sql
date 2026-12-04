CREATE TABLE account_groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    models TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(models)),
    all_models INTEGER NOT NULL DEFAULT 0,
    features TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(features))
);
INSERT INTO account_groups(id,name,all_models,features)
VALUES ('user','User',1,'{"characters":true,"dream":true,"promptAssistant":true}');

CREATE TABLE account_defaults (
    id INTEGER PRIMARY KEY CHECK (id=1),
    group_id TEXT NOT NULL REFERENCES account_groups(id)
);
INSERT INTO account_defaults VALUES (1,'user');

ALTER TABLE accounts ADD COLUMN role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('administrator','user'));
ALTER TABLE accounts ADD COLUMN group_id TEXT REFERENCES account_groups(id);
ALTER TABLE accounts ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN feature_off TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(feature_off));
UPDATE accounts SET role='administrator' WHERE subject='local';
UPDATE accounts SET group_id='user' WHERE role='user';
CREATE INDEX accounts_group ON accounts(group_id);

CREATE TABLE restricted_models (
    model TEXT PRIMARY KEY
);
