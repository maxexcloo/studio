DELETE FROM library_items WHERE kind IN ('instructions', 'templates') OR id LIKE 'legacy:instruction:%';
DELETE FROM library_item_versions WHERE kind IN ('instructions', 'templates') OR id LIKE 'legacy:instruction:%';
DELETE FROM library_proposals WHERE json_extract(entry, '$.kind') IN ('instructions', 'templates')
    OR json_extract(entry, '$.id') LIKE 'legacy:instruction:%';
