DROP INDEX media_legacy;
DROP INDEX media_legacy_item;
ALTER TABLE media DROP COLUMN legacy_key;
ALTER TABLE media DROP COLUMN legacy_item_id;
DROP TABLE legacy_import_records;
