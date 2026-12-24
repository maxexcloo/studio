ALTER TABLE jobs ADD COLUMN lane INTEGER;

-- Places become steps of 1024 in each account's line, so a move renumbers between them; new work
-- without a place follows at id*1024.
UPDATE jobs SET queue_position = ranked.n * 1024
FROM (SELECT id, row_number() OVER (PARTITION BY account_id ORDER BY
    (origin='dream')*8 + (kind='video')*4 + CASE WHEN origin='composer' AND origin_ref<>'' THEN 1
        WHEN origin IN ('chat','mcp') THEN 2 WHEN origin='dream' THEN 3 ELSE 0 END,
    queue_position, id) AS n FROM jobs WHERE status='queued') AS ranked
WHERE jobs.id = ranked.id;
