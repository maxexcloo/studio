INSERT INTO model_capabilities(model,fallback_kind)
SELECT id,data->>'kind' FROM library_items WHERE owner_id=0 AND kind='models' AND data->>'kind'<>''
ON CONFLICT(model) DO UPDATE SET fallback_kind=excluded.fallback_kind;
