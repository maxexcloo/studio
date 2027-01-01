-- The benchmark runs asked for, in the order they run, so those waiting outlast a restart. starts counts how often
-- a run began, as one that Studio stops under begins again.
CREATE TABLE benchmark_runs (
    id INTEGER PRIMARY KEY,
    suite TEXT NOT NULL,
    model TEXT NOT NULL,
    quick INTEGER NOT NULL,
    requester TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'stopped')),
    error TEXT NOT NULL DEFAULT '',
    starts INTEGER NOT NULL DEFAULT 0,
    asked_at INTEGER NOT NULL,
    load_seconds REAL NOT NULL DEFAULT 0,
    seconds REAL NOT NULL DEFAULT 0,
    bytes INTEGER NOT NULL DEFAULT 0
);
