-- Radiance's cold cards carry their capabilities, so a model entry's kind no longer stands in for them.
ALTER TABLE model_capabilities DROP COLUMN fallback_kind;
