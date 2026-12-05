-- Where Work Runs replaced each account's Dream providers and video length.
UPDATE dream_accounts SET settings=json_remove(settings,'$.imageProvider','$.videoProvider','$.videoSeconds');

-- Each save of the policy counts up its version, so an edit can name the version it read.
ALTER TABLE dream_policy ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
