DROP INDEX accounts_legacy;
ALTER TABLE accounts DROP COLUMN legacy_id;
DROP TABLE plugin_migrations;
