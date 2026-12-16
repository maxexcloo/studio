-- Items made before Studio recorded views (when 009 added viewed_at to this database) count as
-- viewed then. Dream's hidden deck cards keep their own unviewed state.
UPDATE media SET viewed_at = (SELECT applied_at FROM schema_migrations WHERE scope = '' AND name = '009_parity.sql')
WHERE viewed_at IS NULL AND hidden = 0
    AND created_at < (SELECT applied_at FROM schema_migrations WHERE scope = '' AND name = '009_parity.sql');
