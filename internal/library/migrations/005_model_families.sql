INSERT INTO model_capabilities(model,family)
SELECT id,data->>'family' FROM library_items WHERE owner_id=0 AND kind='models' AND data->>'family'<>''
ON CONFLICT(model) DO UPDATE SET family=excluded.family;
