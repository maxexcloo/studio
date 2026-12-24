-- Gallery captions were on or off; now they show always, on hover (the old off) or never.
UPDATE account_preferences SET value = CASE json_type(value, '$.tileCaptions')
    WHEN 'true' THEN json_set(value, '$.tileCaptions', 'always')
    ELSE json_remove(value, '$.tileCaptions')
  END
WHERE json_type(value, '$.tileCaptions') IN ('true', 'false');
