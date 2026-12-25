CREATE INDEX IF NOT EXISTS dream_quality_scored ON dream_quality(scored_at) WHERE scored_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS dream_quality_due ON dream_quality(due) WHERE due IS NOT NULL;
