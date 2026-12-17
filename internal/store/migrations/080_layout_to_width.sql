-- Layout's old full and fixed choices are Width's now; Layout starts again at Auto.
UPDATE account_preferences SET value = json_set(json_remove(value, '$.appearance.layout'), '$.appearance.width',
    value->>'$.appearance.layout')
WHERE value->>'$.appearance.layout' IN ('full', 'fixed') AND value->>'$.appearance.width' IS NULL;
UPDATE account_preferences SET value = json_remove(value, '$.appearance.layout')
WHERE value->>'$.appearance.layout' IN ('full', 'fixed');
