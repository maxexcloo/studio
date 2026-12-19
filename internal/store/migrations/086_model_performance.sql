-- How each finished request ran. Unknown measurements are NULL; old samples are pruned.
CREATE TABLE IF NOT EXISTS model_samples (
    id INTEGER PRIMARY KEY,
    model TEXT NOT NULL,
    provider TEXT NOT NULL,
    kind TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    ttft_ms REAL,
    prompt_tokens INTEGER,
    output_tokens INTEGER,
    prefill_tps REAL,
    decode_tps REAL,
    load_ms REAL,
    succeeded INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS model_samples_created ON model_samples(created_at);

CREATE TABLE IF NOT EXISTS benchmarks (
    id INTEGER PRIMARY KEY,
    suite TEXT NOT NULL,
    model TEXT NOT NULL,
    provider TEXT NOT NULL,
    version TEXT NOT NULL,
    reasoning TEXT NOT NULL,
    score REAL,
    metrics TEXT NOT NULL,
    tasks TEXT NOT NULL,
    details TEXT NOT NULL,
    ran_at INTEGER NOT NULL
);
