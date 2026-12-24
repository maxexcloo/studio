-- The Enhance add-ons a job runs with, as a JSON list; NULL follows the model's guide alone.
ALTER TABLE jobs ADD COLUMN enhance_add_ons TEXT;
-- Fix Issues and Uncensored stop being levels: an account that chose one keeps it as an add-on.
UPDATE account_preferences SET value = json_set(value, '$.enhance', 'off', '$.enhanceAddOns', json_array('guides', value->>'$.enhance'))
WHERE value->>'$.enhance' IN ('improve:fix', 'improve:uncensored');
