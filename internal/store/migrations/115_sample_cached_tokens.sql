-- The prompt tokens a provider's prefix cache held.
ALTER TABLE model_samples ADD COLUMN cached_tokens INTEGER;
