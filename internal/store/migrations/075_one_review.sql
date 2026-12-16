-- Review Prompt is one preference: Animate follows reviewFirst, so its own reviewMotion goes.
UPDATE account_preferences SET value = json_remove(value, '$.reviewMotion') WHERE value->>'$.reviewMotion' IS NOT NULL;
