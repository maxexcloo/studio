-- No writer read these seeds; the writers' built-ins are listed instead. Edited ones stay.
DELETE FROM library_item_versions WHERE owner_id = 0 AND version = 1
    AND (kind = 'templates' AND id IN ('appearance-preferences', 'suggestion-context', 'suggestion-specifics')
        OR kind = 'styles' AND id = 'apply-requested-change')
    AND EXISTS (SELECT 1 FROM library_items i WHERE i.owner_id = 0 AND i.kind = library_item_versions.kind
        AND i.id = library_item_versions.id AND i.version = 1);
DELETE FROM library_items WHERE owner_id = 0 AND version = 1
    AND (kind = 'templates' AND id IN ('appearance-preferences', 'suggestion-context', 'suggestion-specifics')
        OR kind = 'styles' AND id = 'apply-requested-change');
