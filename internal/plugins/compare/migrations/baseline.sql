CREATE TABLE comparisons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    prompt TEXT NOT NULL,
    parent_id INTEGER REFERENCES comparisons(id) ON DELETE SET NULL,
    source_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    archived_at INTEGER,
    set_id INTEGER REFERENCES sets(id) ON DELETE SET NULL,
    winner_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    picked_at INTEGER
);
CREATE INDEX comparisons_owner ON comparisons(account_id, id);
CREATE INDEX comparisons_source ON comparisons(source_id);
CREATE INDEX comparisons_set ON comparisons(set_id) WHERE set_id IS NOT NULL;
CREATE INDEX comparisons_winner ON comparisons(winner_id) WHERE winner_id IS NOT NULL;

CREATE TABLE comparison_variants (
    comparison_id INTEGER NOT NULL REFERENCES comparisons(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    label TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
    provider TEXT NOT NULL DEFAULT 'radiance' CHECK (provider IN ('radiance', 'cloud')),
    model TEXT NOT NULL,
    request TEXT NOT NULL CHECK (json_valid(request)),
    job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
    media_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    seed INTEGER GENERATED ALWAYS AS (CASE WHEN json_type(request, '$.seed') = 'integer' THEN request->>'$.seed' END) VIRTUAL,
    PRIMARY KEY(comparison_id,position),
    CHECK (job_id IS NULL OR media_id IS NULL)
);
CREATE INDEX comparison_variants_media ON comparison_variants(media_id);
CREATE INDEX comparison_variants_job ON comparison_variants(job_id);

DROP VIEW compared_media;
CREATE VIEW compared_media(media_id, job_id, comparison_id, archived) AS
    SELECT v.media_id, v.job_id, v.comparison_id, c.archived_at IS NOT NULL
    FROM comparison_variants v JOIN comparisons c ON c.id = v.comparison_id;
