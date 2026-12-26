-- migration: 001_compare.sql
CREATE TABLE comparisons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    prompt TEXT NOT NULL,
    parent_id INTEGER REFERENCES comparisons(id) ON DELETE SET NULL,
    source_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    winner_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    taste_rating_id INTEGER,
    rating TEXT NOT NULL DEFAULT 'neutral',
    created_at INTEGER NOT NULL,
    archived_at INTEGER
);
CREATE INDEX comparisons_owner ON comparisons(account_id, id);
CREATE TABLE comparison_variants (
    comparison_id INTEGER NOT NULL REFERENCES comparisons(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    label TEXT NOT NULL,
    kind TEXT NOT NULL,
    model TEXT NOT NULL,
    request TEXT NOT NULL CHECK (json_valid(request)),
    job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
    PRIMARY KEY(comparison_id,position)
);
-- migration: 002_relink.sql
-- Core migration 016 unlinks jobs that aren't Dream's; comparison jobs stay linked.
UPDATE jobs SET linked = 1 WHERE id IN (SELECT job_id FROM comparison_variants WHERE job_id IS NOT NULL);
-- migration: 003_media_variants.sql
-- A variant may be existing media instead of a job.
ALTER TABLE comparison_variants ADD COLUMN media_id INTEGER REFERENCES media(id) ON DELETE SET NULL;

-- Replaces core's empty view, so the gallery marks and filters compared media.
DROP VIEW compared_media;
CREATE VIEW compared_media(media_id) AS
    SELECT m.id FROM comparison_variants v JOIN media m ON m.job_id = v.job_id
    UNION ALL
    SELECT media_id FROM comparison_variants WHERE media_id IS NOT NULL;
-- migration: 004_legacy_key.sql
-- The legacy comparison an imported one mirrors.
ALTER TABLE comparisons ADD COLUMN legacy_key TEXT;
CREATE UNIQUE INDEX comparisons_legacy_key ON comparisons(legacy_key);
-- migration: 005_runs.sql
-- A comparison asked for its variants' results, which make one run.
UPDATE jobs SET origin = 'compare', origin_ref = CAST(v.comparison_id AS TEXT)
FROM comparison_variants v WHERE v.job_id = jobs.id;
UPDATE media SET origin = 'compare', origin_ref = CAST(v.comparison_id AS TEXT)
FROM comparison_variants v WHERE v.job_id = media.job_id;
-- migration: 006_drop_legacy_key.sql
-- No comparison is imported any more, so nothing reads or writes their legacy key.
DROP INDEX comparisons_legacy_key;
ALTER TABLE comparisons DROP COLUMN legacy_key;
-- migration: 007_compared_media.sql
DROP VIEW compared_media;
CREATE VIEW compared_media(media_id, job_id) AS SELECT media_id, job_id FROM comparison_variants;
CREATE INDEX comparison_variants_media ON comparison_variants(media_id);
CREATE INDEX comparison_variants_job ON comparison_variants(job_id);
-- migration: 008_media_references.sql
-- Deleting an item looks up the comparisons that reference it.
CREATE INDEX comparisons_source ON comparisons(source_id);
CREATE INDEX comparisons_winner ON comparisons(winner_id);
-- migration: 009_variant_verdicts.sql
-- A comparison's rating becomes the verdict on its variants' media: a like goes to its winner, or to
-- every variant without one, and a dislike to every variant. Media that already has a verdict keeps it.
CREATE TEMP TABLE rated(media_id INTEGER PRIMARY KEY, verdict TEXT NOT NULL);
INSERT OR IGNORE INTO rated
SELECT m.id, c.rating
FROM comparisons c JOIN comparison_variants v ON v.comparison_id = c.id LEFT JOIN jobs j ON j.id = v.job_id,
     json_each(iif(j.id IS NULL, json_array(v.media_id), (SELECT json_group_array(r.id) FROM media r WHERE r.job_id = j.id))) ids
JOIN media m ON m.id = ids.value
WHERE c.rating = 'dislike' AND m.account_id = c.account_id AND m.verdict = 'neutral' AND m.deleted_at IS NULL AND NOT m.hidden;
INSERT OR IGNORE INTO rated
SELECT m.id, c.rating
FROM comparisons c JOIN comparison_variants v ON v.comparison_id = c.id LEFT JOIN jobs j ON j.id = v.job_id,
     json_each(iif(j.id IS NULL, json_array(v.media_id), (SELECT json_group_array(r.id) FROM media r WHERE r.job_id = j.id))) ids
JOIN media m ON m.id = ids.value
WHERE c.rating = 'like' AND (c.winner_id IS NULL OR c.winner_id = m.id)
  AND m.account_id = c.account_id AND m.verdict = 'neutral' AND m.deleted_at IS NULL AND NOT m.hidden;
INSERT INTO media_verdicts(media_id, previous, created_at) SELECT media_id, 'neutral', unixepoch('now') * 1000 FROM rated;
UPDATE media SET verdict = (SELECT verdict FROM rated WHERE media_id = media.id) WHERE id IN (SELECT media_id FROM rated);
DROP TABLE rated;

ALTER TABLE comparisons DROP COLUMN rating;
-- A winner's like teaches Taste as any other, so the winner no longer keeps a rating of its own.
ALTER TABLE comparisons DROP COLUMN taste_rating_id;
-- migration: 010_variant_provider.sql
-- A variant's kind is what it makes and its provider where it runs, as a job's are. It holds a job
-- or existing media, never both.
DROP VIEW compared_media;
CREATE TABLE comparison_variants_new (
    comparison_id INTEGER NOT NULL REFERENCES comparisons(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    label TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
    provider TEXT NOT NULL DEFAULT 'radiance' CHECK (provider IN ('radiance', 'cloud')),
    model TEXT NOT NULL,
    request TEXT NOT NULL CHECK (json_valid(request)),
    job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
    media_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    PRIMARY KEY(comparison_id,position),
    CHECK (job_id IS NULL OR media_id IS NULL)
);
INSERT INTO comparison_variants_new (comparison_id, position, label, kind, provider, model, request, job_id, media_id)
SELECT comparison_id, position, label, CASE WHEN kind LIKE 'cloud.%' THEN substr(kind, 7) ELSE kind END,
    CASE WHEN kind LIKE 'cloud.%' THEN 'cloud' ELSE 'radiance' END, model, request, job_id,
    CASE WHEN job_id IS NULL THEN media_id END
FROM comparison_variants;
DROP TABLE comparison_variants;
ALTER TABLE comparison_variants_new RENAME TO comparison_variants;
CREATE INDEX comparison_variants_media ON comparison_variants(media_id);
CREATE INDEX comparison_variants_job ON comparison_variants(job_id);
CREATE VIEW compared_media(media_id, job_id) AS SELECT media_id, job_id FROM comparison_variants;
-- migration: 011_compared_media_comparison.sql
DROP VIEW compared_media;
CREATE VIEW compared_media(media_id, job_id, comparison_id) AS SELECT media_id, job_id, comparison_id FROM comparison_variants;
-- migration: 012_variant_seed.sql
-- A variant's seed, read from its request so the value is stored once.
ALTER TABLE comparison_variants ADD COLUMN seed INTEGER
    GENERATED ALWAYS AS (CASE WHEN json_type(request, '$.seed') = 'integer' THEN request->>'$.seed' END) VIRTUAL;
-- migration: 013_sets.sql
-- A comparison owns the set its variants' results join, which Studio's migration named by its ID.
ALTER TABLE comparisons ADD COLUMN set_id INTEGER REFERENCES sets(id) ON DELETE SET NULL;
CREATE INDEX comparisons_set ON comparisons(set_id) WHERE set_id IS NOT NULL;
UPDATE comparisons SET set_id = s.id FROM sets s
WHERE s.account_id = comparisons.account_id AND s.origin = 'compare' AND s.origin_ref = CAST(comparisons.id AS TEXT)
    AND s.origin_ref <> ''; -- lets the lookup use sets_named
UPDATE sets SET origin_ref = '' WHERE origin = 'compare';
-- migration: 014_variant_input.sql
-- A variant keeps the request it asked for by Studio's names, as a job submission takes it, rather
-- than by Radiance's with Studio's own settings beside them.
CREATE TEMP TABLE variant_loras AS
WITH adapters AS (
    SELECT rowid AS id, request, CASE WHEN json_type(request, '$.loras') IS NOT NULL THEN '$.loras' ELSE '$.lora' END AS path
    FROM comparison_variants
), entries AS (
    -- A list of entries, or a lone entry.
    SELECT a.id, a.request, CAST(e.key AS INTEGER) AS position, e.type, e.value FROM adapters a, json_each(a.request, a.path) e
    WHERE json_type(a.request, a.path) = 'array'
    UNION ALL
    SELECT a.id, a.request, 0, json_type(a.request, a.path),
        CASE json_type(a.request, a.path) WHEN 'text' THEN a.request ->> a.path ELSE a.request -> a.path END FROM adapters a
    WHERE json_type(a.request, a.path) = 'text' OR json_type(a.request, a.path || '.name') IS NOT NULL
), named AS (
    SELECT id, request, position,
        CASE WHEN type = 'object' THEN value ->> 'name'
            WHEN value GLOB '*:[0-9.-]*' THEN substr(value, 1, instr(value, ':') - 1) ELSE value END AS name,
        CASE WHEN type = 'object' THEN coalesce(value ->> 'strength', value ->> 'weight', value ->> 'scale', 1)
            WHEN value GLOB '*:[0-9.-]*' THEN CAST(substr(value, instr(value, ':') + 1) AS REAL) ELSE 1 END AS strength
    FROM entries WHERE type = 'text' OR type = 'object' AND coalesce(value ->> 'enabled', 1) <> 0
    UNION ALL
    -- A map of name to strength.
    SELECT a.id, a.request, 0, e.key, e.value FROM adapters a, json_each(a.request, a.path) e
    WHERE json_type(a.request, a.path) = 'object' AND json_type(a.request, a.path || '.name') IS NULL AND e.type IN ('integer', 'real')
)
SELECT id, json_group_array(json(json_patch('{}', json_object('name', trim(name), 'strength', strength, 'triggers',
    CASE WHEN json_type(request, '$.loraTriggers."' || trim(name) || '"') = 'array' THEN json(request -> ('$.loraTriggers."' || trim(name) || '"')) END)))
    ORDER BY position, name) AS loras
FROM named WHERE trim(coalesce(name, '')) <> '' AND strength <> 0 GROUP BY id;

CREATE TEMP TABLE variant_references AS
SELECT id, json_group_array(json_object('id', CAST(ref AS INTEGER), 'role', CASE WHEN role IN ('reference', 'start', 'end') THEN role
    WHEN kind = 'video' THEN 'start' ELSE 'reference' END) ORDER BY position) AS refs
FROM (SELECT v.rowid AS id, v.kind, CAST(r.key AS INTEGER) AS position, CASE r.type WHEN 'object' THEN r.value ->> 'id' ELSE r.value END AS ref,
    coalesce(nullif(v.request ->> ('$.referenceRoles[' || r.key || ']'), ''), CASE r.type WHEN 'object' THEN r.value ->> 'role' END) AS role
    FROM comparison_variants v, json_each(v.request, '$.referenceIds') r WHERE json_type(v.request, '$.referenceIds') = 'array')
WHERE CAST(ref AS INTEGER) > 0 GROUP BY id;

UPDATE comparison_variants SET request = json_patch('{}', json_object(
    'prompt', CASE WHEN json_type(request, '$.prompt') = 'text' THEN nullif(request ->> '$.prompt', '') END,
    'steps', coalesce(CASE WHEN json_type(request, '$.num_inference_steps') = 'integer' THEN request -> '$.num_inference_steps' END,
        CASE WHEN json_type(request, '$.steps') = 'integer' THEN request -> '$.steps' END),
    'guidance', CASE WHEN json_type(request, '$.guidance_scale') IN ('integer', 'real') THEN request -> '$.guidance_scale' END,
    'negative', CASE WHEN json_type(request, '$.negative_prompt') = 'text' THEN nullif(request ->> '$.negative_prompt', '') END,
    -- A negative seed asked Radiance for a random one.
    'seed', CASE WHEN json_type(request, '$.seed') = 'integer' AND request ->> '$.seed' >= 0 THEN request -> '$.seed' END,
    'size', CASE WHEN json_type(request, '$.size') = 'text' THEN nullif(request ->> '$.size', '') END,
    'aspect', CASE WHEN json_type(request, '$.aspect_ratio') = 'text' THEN nullif(request ->> '$.aspect_ratio', '') END,
    'seconds', coalesce(CASE WHEN json_type(request, '$.seconds') IN ('integer', 'real') THEN request -> '$.seconds'
        WHEN json_type(request, '$.seconds') = 'text' AND CAST(request ->> '$.seconds' AS REAL) > 0 THEN CAST(request ->> '$.seconds' AS REAL) END,
        CASE WHEN json_type(request, '$.duration') IN ('integer', 'real') THEN request -> '$.duration' END),
    'count', CASE WHEN json_type(request, '$.n') = 'integer' THEN request -> '$.n' END,
    'sampler', CASE WHEN json_type(request, '$.sampler') = 'text' THEN nullif(request ->> '$.sampler', '') END,
    'scheduler', CASE WHEN json_type(request, '$.scheduler') = 'text' THEN nullif(request ->> '$.scheduler', '') END,
    'quality', CASE WHEN json_type(request, '$.quality') = 'text' THEN nullif(request ->> '$.quality', '') END,
    'resolution', CASE WHEN json_type(request, '$.resolution') = 'text' THEN nullif(request ->> '$.resolution', '') END,
    'background', CASE WHEN json_type(request, '$.background') = 'text' THEN nullif(request ->> '$.background', '') END,
    'loras', json((SELECT loras FROM variant_loras l WHERE l.id = comparison_variants.rowid)),
    'references', json((SELECT refs FROM variant_references r WHERE r.id = comparison_variants.rowid)),
    'mask', CASE WHEN json_type(request, '$.mask') = 'text' THEN nullif(request ->> '$.mask', '') END,
    'upscaleAfter', CASE WHEN json_type(request, '$.upscaleAfter') = 'true' THEN json('true') END,
    'enhance', CASE WHEN json_type(request, '$.enhance') = 'text' THEN nullif(request ->> '$.enhance', '') END));
DROP TABLE variant_loras;
DROP TABLE variant_references;
-- migration: 015_drop_winner.sql
DROP INDEX comparisons_winner;
ALTER TABLE comparisons DROP COLUMN winner_id;
-- migration: 016_pick_winner.sql
-- The result picked as a comparison's winner, which Dream learns from as from its own comparisons.
ALTER TABLE comparisons ADD COLUMN winner_id INTEGER REFERENCES media(id) ON DELETE SET NULL;
ALTER TABLE comparisons ADD COLUMN picked_at INTEGER;
CREATE INDEX comparisons_winner ON comparisons(winner_id) WHERE winner_id IS NOT NULL;
-- migration: 017_compared_media_archived.sql
DROP VIEW compared_media;
CREATE VIEW compared_media(media_id, job_id, comparison_id, archived) AS
	SELECT v.media_id, v.job_id, v.comparison_id, c.archived_at IS NOT NULL
	FROM comparison_variants v JOIN comparisons c ON c.id = v.comparison_id;
