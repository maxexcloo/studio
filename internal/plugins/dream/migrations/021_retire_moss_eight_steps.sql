-- Waiting cards made at 8 steps on a MOSS model whose record says more, which Dream sent before it
-- ran every model at its record's steps, came out smeared; Dream passes them as glitches. The
-- three MOSS models trained for 8 steps keep theirs.
CREATE TEMP TABLE retired AS
SELECT DISTINCT c.id FROM dream_cards c JOIN dream_jobs d ON d.card_id = c.id AND d.active = 1 JOIN jobs j ON j.id = d.job_id
WHERE c.status = 'ready' AND json_extract(j.request, '$.num_inference_steps') = 8 AND j.model LIKE '%moss%'
    AND j.model NOT LIKE 'kromoss%' AND j.model NOT LIKE 'moss-image-sft-turbo%' AND j.model NOT LIKE '%realism-stable-yogi%';

INSERT INTO dream_members(card_id, media_id, choice)
SELECT d.card_id, m.id, 'pass' FROM retired r JOIN dream_jobs d ON d.card_id = r.id AND d.active = 1
JOIN media m ON m.job_id = d.job_id AND m.deleted_at IS NULL
WHERE true ON CONFLICT(card_id, media_id) DO UPDATE SET choice = 'pass', previous_verdict = NULL;

UPDATE dream_cards SET status = 'decided', verdict = 'dislike', pass_reason = 'glitch', decided_by = 'dream',
    decided_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE id IN (SELECT id FROM retired);

DROP TABLE retired;
