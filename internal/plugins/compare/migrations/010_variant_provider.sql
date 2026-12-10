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
