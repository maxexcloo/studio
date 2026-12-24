-- A new project's suggestion lists pictures its brief holds and says what is fixed and what open.
-- An idea close to an archived project suggests bringing it back (restore), and two projects grown
-- alike suggest folding one (merge_id) into the other (merge).
CREATE TABLE dream_proposals_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    project_id INTEGER REFERENCES dream_projects(id) ON DELETE CASCADE,
    body TEXT NOT NULL CHECK(json_valid(body)),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'dismissed')),
    created_at INTEGER NOT NULL,
    applied_id INTEGER REFERENCES dream_projects(id) ON DELETE SET NULL,
    applied_version INTEGER,
    kind TEXT NOT NULL DEFAULT 'project' CHECK (kind IN ('project', 'brief', 'pacing', 'restore', 'merge')),
    key TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    why TEXT NOT NULL DEFAULT '',
    evidence TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(evidence)),
    reason TEXT NOT NULL DEFAULT '',
    decided_at INTEGER,
    proposed_by TEXT NOT NULL DEFAULT 'you' CHECK (proposed_by IN ('you', 'dream')),
    examples TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(examples)),
    scope TEXT NOT NULL DEFAULT '',
    merge_id INTEGER REFERENCES dream_projects(id) ON DELETE CASCADE
);
INSERT INTO dream_proposals_new (id, account_id, project_id, body, status, created_at, applied_id, applied_version, kind, key, title,
    why, evidence, reason, decided_at, proposed_by)
SELECT id, account_id, project_id, body, status, created_at, applied_id, applied_version, kind, key, title, why, evidence, reason,
    decided_at, proposed_by
FROM dream_proposals;
DELETE FROM sqlite_sequence WHERE name = 'dream_proposals_new';
INSERT INTO sqlite_sequence SELECT 'dream_proposals_new', seq FROM sqlite_sequence WHERE name = 'dream_proposals';
DROP TABLE dream_proposals;
ALTER TABLE dream_proposals_new RENAME TO dream_proposals;
CREATE INDEX dream_proposals_key ON dream_proposals(account_id,key,decided_at);
CREATE INDEX dream_proposals_owner ON dream_proposals(account_id,status,id);
