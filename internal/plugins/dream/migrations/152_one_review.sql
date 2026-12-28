-- One vision request marks an image and scores it against its project's brief, so an image still without
-- a brief score keeps the brief review's failed attempts as its check's.
UPDATE dream_quality SET attempts = 0, due = NULL WHERE scored_at IS NOT NULL;
UPDATE dream_quality SET attempts = iif(scored_at IS NULL, min(attempts, m.ai_attempts), m.ai_attempts), due = m.ai_due
    FROM dream_members m WHERE m.media_id = dream_quality.media_id AND m.ai_score IS NULL AND m.ai_attempts > 0;
ALTER TABLE dream_members DROP COLUMN ai_attempts;
ALTER TABLE dream_members DROP COLUMN ai_due;
ALTER TABLE dream_members DROP COLUMN ai_reviewed_at;
-- Nothing sets a member's rating or reads whether a card was once kept.
DROP INDEX dream_members_rating;
ALTER TABLE dream_members DROP COLUMN rating_id;
ALTER TABLE dream_cards DROP COLUMN kept;
