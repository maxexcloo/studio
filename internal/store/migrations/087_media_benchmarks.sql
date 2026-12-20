-- A benchmark result keeps what it was measured on, such as "2 cards" or "Text to video".
CREATE TABLE benchmarks_new (
    id INTEGER PRIMARY KEY,
    suite TEXT NOT NULL,
    model TEXT NOT NULL,
    provider TEXT NOT NULL,
    version TEXT NOT NULL,
    reasoning TEXT NOT NULL,
    setup TEXT NOT NULL DEFAULT '',
    score REAL,
    metrics TEXT NOT NULL,
    tasks TEXT NOT NULL,
    details TEXT NOT NULL,
    ran_at INTEGER NOT NULL
);
INSERT INTO benchmarks_new(id,suite,model,provider,version,reasoning,score,metrics,tasks,details,ran_at)
    SELECT id,suite,model,provider,version,reasoning,score,metrics,tasks,details,ran_at FROM benchmarks;
DROP TABLE benchmarks;
ALTER TABLE benchmarks_new RENAME TO benchmarks;
