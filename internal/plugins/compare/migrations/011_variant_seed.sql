-- A variant's seed, read from its request so the value is stored once.
ALTER TABLE comparison_variants ADD COLUMN seed INTEGER
    GENERATED ALWAYS AS (CASE WHEN json_type(request, '$.seed') = 'integer' THEN request->>'$.seed' END) VIRTUAL;
