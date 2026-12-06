-- A run is what was submitted together: results of jobs admitted as one group share the group's
-- set, which takes over any title one of their sets had.
CREATE TEMP TABLE run_moves AS
SELECT DISTINCT j.account_id, CAST(j.id AS TEXT) AS old, CAST(j.group_id AS TEXT) AS new
FROM jobs j WHERE j.group_id IS NOT NULL AND j.group_id <> j.id;
UPDATE media SET set_id = m.new FROM run_moves m WHERE media.account_id = m.account_id AND media.set_id = m.old;
INSERT INTO set_titles SELECT t.account_id, m.new, t.title FROM set_titles t
JOIN run_moves m ON m.account_id = t.account_id AND m.old = t.set_id WHERE true
ON CONFLICT DO NOTHING;
DELETE FROM set_titles WHERE EXISTS (SELECT 1 FROM run_moves m WHERE m.account_id = set_titles.account_id AND m.old = set_titles.set_id);
DROP TABLE run_moves;

-- The gallery lists one thread's items, such as a chat's.
CREATE INDEX media_origin_ref ON media (account_id, origin_ref) WHERE origin_ref <> '';
