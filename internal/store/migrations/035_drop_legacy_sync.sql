-- The legacy sync is gone; its change hashes and tombstones have no reader.
DROP TABLE legacy_hashes;
DROP TABLE legacy_tombstones;
ALTER TABLE media DROP COLUMN legacy_hash;
