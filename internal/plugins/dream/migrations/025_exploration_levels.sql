-- Dream's exploration levels are Familiar, Balanced and Exploratory.
UPDATE dream_accounts SET settings=json_set(settings,'$.exploration',
    CASE settings->>'exploration' WHEN 'adaptive' THEN 'balanced' ELSE 'exploratory' END)
WHERE settings->>'exploration' IN ('adaptive','adventurous');
