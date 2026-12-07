-- No comparison is imported any more, so nothing reads or writes their legacy key.
DROP INDEX comparisons_legacy_key;
ALTER TABLE comparisons DROP COLUMN legacy_key;
