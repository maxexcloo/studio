-- The legacy comparison an imported one mirrors.
ALTER TABLE comparisons ADD COLUMN legacy_key TEXT;
CREATE UNIQUE INDEX comparisons_legacy_key ON comparisons(legacy_key);
