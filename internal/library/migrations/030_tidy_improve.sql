-- Improve keeps eight built-ins: Concise and One Prompt fold into Tidy, Unexpected into Creative,
-- Text & Signage into Fix Issues and Candid into Photographic. The previous app's two
-- uncensored-only Improve templates become one, Uncensored, copied from its record.
DELETE FROM library_item_versions WHERE owner_id=0 AND kind='styles' AND id IN
    ('improve:concise', 'improve:structure', 'improve:unexpected', 'improve:lettering', 'improve:candid', 'legacy:improve:nude');
DELETE FROM library_items WHERE owner_id=0 AND kind='styles' AND id IN
    ('improve:concise', 'improve:structure', 'improve:unexpected', 'improve:lettering', 'improve:candid', 'legacy:improve:nude');
DELETE FROM library_style_seeds WHERE id IN
    ('improve:concise', 'improve:structure', 'improve:unexpected', 'improve:lettering', 'improve:candid');
INSERT INTO library_items(owner_id, kind, id, name, description, data, uncensored, version)
SELECT 0, 'styles', 'improve:uncensored', 'Uncensored', description, data, 1, 1
FROM library_items WHERE owner_id=0 AND kind='styles' AND id='legacy:improve:uncensored';
DELETE FROM library_item_versions WHERE owner_id=0 AND kind='styles' AND id='legacy:improve:uncensored';
DELETE FROM library_items WHERE owner_id=0 AND kind='styles' AND id='legacy:improve:uncensored';
