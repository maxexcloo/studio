-- Qwen Image 2.1 was seeded with 28 steps where its card says 40. A record nobody has saved since
-- follows its card instead, as a new Studio's does. It stays reviewed, at its next version.
UPDATE library_items SET data = json_remove(data, '$.defaults.num_inference_steps'), version = version + 1,
    reviewed_version = CASE WHEN reviewed_version = version THEN version + 1 ELSE reviewed_version END
WHERE owner_id = 0 AND kind = 'models' AND id = 'qwen-image-2.1-iq8r' AND version = 1
    AND data ->> '$.defaults.num_inference_steps' = 28
    AND NOT EXISTS (SELECT 1 FROM library_item_versions v WHERE v.owner_id = library_items.owner_id AND v.kind = library_items.kind
        AND v.id = library_items.id AND v.saved_by IS NOT NULL);
