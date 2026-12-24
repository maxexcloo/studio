-- Fix Issues and Uncensored stop being Enhance levels and become add-ons, edited or not.
UPDATE library_items SET data = json_set(data, '$.modifier', json('true'))
WHERE owner_id = 0 AND kind = 'styles' AND id IN ('improve:fix', 'improve:uncensored');
