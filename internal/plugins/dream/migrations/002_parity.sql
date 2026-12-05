ALTER TABLE dream_accounts ADD COLUMN provider TEXT NOT NULL DEFAULT 'radiance';
ALTER TABLE dream_cards ADD COLUMN provider TEXT NOT NULL DEFAULT 'radiance';
ALTER TABLE dream_cards ADD COLUMN notes TEXT NOT NULL DEFAULT '';
ALTER TABLE dream_cards ADD COLUMN review_score INTEGER;
ALTER TABLE dream_cards ADD COLUMN review_note TEXT NOT NULL DEFAULT '';

CREATE TABLE dream_projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    styles TEXT NOT NULL,
    avoid TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0,
    version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX dream_projects_owner ON dream_projects(account_id,id);

ALTER TABLE dream_cards ADD COLUMN project_id INTEGER REFERENCES dream_projects(id) ON DELETE SET NULL;
CREATE INDEX dream_cards_project ON dream_cards(account_id,project_id,id) WHERE project_id IS NOT NULL;

CREATE TABLE dream_project_versions (
    project_id INTEGER NOT NULL REFERENCES dream_projects(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    styles TEXT NOT NULL,
    avoid TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    PRIMARY KEY(project_id,version)
);

CREATE TABLE dream_proposals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    project_id INTEGER REFERENCES dream_projects(id) ON DELETE CASCADE,
    body TEXT NOT NULL CHECK(json_valid(body)),
    status TEXT NOT NULL DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    applied_id INTEGER REFERENCES dream_projects(id) ON DELETE SET NULL,
    applied_version INTEGER
);
CREATE INDEX dream_proposals_owner ON dream_proposals(account_id,status,id);

CREATE TABLE dream_visits (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    visited_at INTEGER NOT NULL
);

CREATE TABLE dream_policy (
    id INTEGER PRIMARY KEY CHECK(id=1),
    image_limit INTEGER NOT NULL,
    video_limit INTEGER NOT NULL
);

CREATE TABLE dream_allocations (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    image_limit INTEGER,
    video_limit INTEGER
);

CREATE TABLE dream_quota_resets (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    kind TEXT NOT NULL,
    last_job_id INTEGER NOT NULL,
    PRIMARY KEY(account_id,day,kind)
);
