-- A guide is filed under the key it serves (radiance.Kin): a Radiance card's family, the cloud
-- models' family, or a model's own ID, so bindings go. The previous app's guides move to their keys.
WITH moves(old, new) AS (VALUES ('legacy:krea2', 'krea2'), ('legacy:ltx-2-5', 'ltx2'), ('legacy:minimax-h3', 'minimax_h3'),
	('legacy:moss-image', 'moss_image'), ('legacy:qwen-image-21', 'qwen_image_21'), ('legacy:grok', 'grok-imagine'))
UPDATE library_items SET id=(SELECT new FROM moves WHERE old=library_items.id)
WHERE owner_id=0 AND kind='guides' AND id IN (SELECT old FROM moves)
	AND NOT EXISTS (SELECT 1 FROM library_items t WHERE t.owner_id=0 AND t.kind='guides' AND t.id=(SELECT new FROM moves WHERE old=library_items.id));
WITH moves(old, new) AS (VALUES ('legacy:krea2', 'krea2'), ('legacy:ltx-2-5', 'ltx2'), ('legacy:minimax-h3', 'minimax_h3'),
	('legacy:moss-image', 'moss_image'), ('legacy:qwen-image-21', 'qwen_image_21'), ('legacy:grok', 'grok-imagine'))
UPDATE library_item_versions SET id=(SELECT new FROM moves WHERE old=library_item_versions.id)
WHERE owner_id=0 AND kind='guides' AND id IN (SELECT old FROM moves)
	AND NOT EXISTS (SELECT 1 FROM library_item_versions t WHERE t.owner_id=0 AND t.kind='guides' AND t.id=(SELECT new FROM moves WHERE old=library_item_versions.id));
DELETE FROM library_item_versions WHERE owner_id=0 AND kind='guide-bindings';
DELETE FROM library_items WHERE owner_id=0 AND kind='guide-bindings';
