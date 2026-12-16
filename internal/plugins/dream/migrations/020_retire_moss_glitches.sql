-- Waiting cards made on the four MOSS turbo records before their guidance fix (16 Dec 08:00 UTC)
-- came out broken; Dream passes them as glitches, which teaches nothing and hides nothing.
CREATE TEMP TABLE retired AS
SELECT DISTINCT c.id FROM dream_cards c JOIN dream_jobs d ON d.card_id = c.id AND d.active = 1 JOIN jobs j ON j.id = d.job_id
WHERE c.status = 'ready' AND j.created_at < 1797408000000
    AND j.model IN ('moss-image-sft-turbo', 'juggernaut-moss-turbo-beta', 'kromoss', 'realism-stable-yogi-v2');

INSERT INTO dream_members(card_id, media_id, choice)
SELECT d.card_id, m.id, 'pass' FROM retired r JOIN dream_jobs d ON d.card_id = r.id AND d.active = 1
JOIN media m ON m.job_id = d.job_id AND m.deleted_at IS NULL
WHERE true ON CONFLICT(card_id, media_id) DO UPDATE SET choice = 'pass', previous_verdict = NULL;

UPDATE dream_cards SET status = 'decided', verdict = 'dislike', pass_reason = 'glitch', decided_by = 'dream',
    decided_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE id IN (SELECT id FROM retired);

DROP TABLE retired;
