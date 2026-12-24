-- A saved Uploads view says so itself, so its origins can narrow it.
UPDATE gallery_views SET filters = json_remove(json_set(filters, '$.uploads', json('true')), '$.origins')
WHERE json_array_length(filters, '$.origins') = 2 AND EXISTS (SELECT 1 FROM json_each(filters, '$.origins') WHERE value = 'upload')
    AND EXISTS (SELECT 1 FROM json_each(filters, '$.origins') WHERE value = 'share');
