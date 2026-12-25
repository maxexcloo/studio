-- A Studio already in use never shows its first administrator the setup steps.
INSERT INTO studio_settings(key,value) SELECT 'setup','true' WHERE EXISTS(SELECT 1 FROM accounts);
