-- Cards, proposals and the policy accept only the values Dream writes, and deleting a Taste rating or an
-- item finds what refers to it by index. Rows with a value Dream no longer writes take the nearest one.
CREATE TABLE dream_cards_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    format TEXT NOT NULL CHECK (format IN ('single', 'pair', 'set')),
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
    status TEXT NOT NULL CHECK (status IN ('pending', 'generating', 'ready', 'failed', 'decided', 'withdrawn')),
    prompt TEXT NOT NULL,
    reason TEXT NOT NULL,
    source_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    parent_card INTEGER REFERENCES dream_cards(id) ON DELETE SET NULL,
    verdict TEXT NOT NULL DEFAULT '',
    rating_id INTEGER REFERENCES taste_ratings(id) ON DELETE SET NULL,
    error TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    decided_at INTEGER,
    provider TEXT NOT NULL DEFAULT 'radiance' CHECK (provider IN ('radiance', 'cloud')),
    notes TEXT NOT NULL DEFAULT '',
    review_score INTEGER,
    review_note TEXT NOT NULL DEFAULT '',
    project_id INTEGER REFERENCES dream_projects(id) ON DELETE SET NULL,
    members INTEGER NOT NULL DEFAULT 1,
    source TEXT NOT NULL DEFAULT 'explore' CHECK (source IN
        ('explore', 'taste', 'project', 'steer', 'comparison', 'series', 'revisit', 'remaster', 'animate', 'extend', 'love')),
    question TEXT NOT NULL DEFAULT '',
    inputs TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(inputs)),
    pass_reason TEXT NOT NULL DEFAULT '' CHECK (pass_reason IN ('', 'taste', 'similar', 'glitch', 'skip')),
    attempts INTEGER NOT NULL DEFAULT 0,
    decided_by TEXT NOT NULL DEFAULT 'you' CHECK (decided_by IN ('you', 'dream'))
);
INSERT INTO dream_cards_new (id, account_id, format, kind, status, prompt, reason, source_id, parent_card, verdict, rating_id, error,
    created_at, decided_at, provider, notes, review_score, review_note, project_id, members, source, question, inputs, pass_reason,
    attempts, decided_by)
SELECT id, account_id, iif(format IN ('single', 'pair', 'set'), format, 'single'), kind,
    iif(status IN ('pending', 'generating', 'ready', 'failed', 'decided', 'withdrawn'), status, 'withdrawn'), prompt, reason,
    source_id, parent_card, verdict, rating_id, error, created_at, decided_at, iif(provider = 'cloud', 'cloud', 'radiance'), notes,
    review_score, review_note, project_id, members,
    iif(source IN ('explore', 'taste', 'project', 'steer', 'comparison', 'series', 'revisit', 'remaster', 'animate', 'extend', 'love'),
        source, 'explore'),
    question, inputs, iif(pass_reason IN ('taste', 'similar', 'glitch', 'skip'), pass_reason, ''), attempts,
    iif(decided_by = 'dream', 'dream', 'you')
FROM dream_cards;
DELETE FROM sqlite_sequence WHERE name = 'dream_cards_new';
INSERT INTO sqlite_sequence SELECT 'dream_cards_new', seq FROM sqlite_sequence WHERE name = 'dream_cards';
DROP TABLE dream_cards;
ALTER TABLE dream_cards_new RENAME TO dream_cards;
CREATE INDEX dream_cards_decided ON dream_cards(account_id,decided_at) WHERE status='decided';
CREATE INDEX dream_cards_feed ON dream_cards(account_id,status,id);
CREATE INDEX dream_cards_parent ON dream_cards(parent_card);
CREATE INDEX dream_cards_project ON dream_cards(account_id,project_id,id) WHERE project_id IS NOT NULL;
CREATE INDEX dream_cards_rating ON dream_cards(rating_id);
CREATE INDEX dream_cards_source ON dream_cards(source_id);

CREATE TABLE dream_proposals_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    project_id INTEGER REFERENCES dream_projects(id) ON DELETE CASCADE,
    body TEXT NOT NULL CHECK(json_valid(body)),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'dismissed')),
    created_at INTEGER NOT NULL,
    applied_id INTEGER REFERENCES dream_projects(id) ON DELETE SET NULL,
    applied_version INTEGER,
    kind TEXT NOT NULL DEFAULT 'project' CHECK (kind IN ('project', 'brief', 'pacing')),
    key TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    why TEXT NOT NULL DEFAULT '',
    evidence TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(evidence)),
    reason TEXT NOT NULL DEFAULT '',
    decided_at INTEGER,
    proposed_by TEXT NOT NULL DEFAULT 'you' CHECK (proposed_by IN ('you', 'dream'))
);
INSERT INTO dream_proposals_new (id, account_id, project_id, body, status, created_at, applied_id, applied_version, kind, key, title,
    why, evidence, reason, decided_at, proposed_by)
SELECT id, account_id, project_id, body, iif(status IN ('pending', 'accepted', 'dismissed'), status, 'dismissed'), created_at,
    applied_id, applied_version, iif(kind IN ('project', 'brief', 'pacing'), kind, 'project'), key, title, why, evidence, reason,
    decided_at, iif(proposed_by = 'dream', 'dream', 'you')
FROM dream_proposals;
DELETE FROM sqlite_sequence WHERE name = 'dream_proposals_new';
INSERT INTO sqlite_sequence SELECT 'dream_proposals_new', seq FROM sqlite_sequence WHERE name = 'dream_proposals';
DROP TABLE dream_proposals;
ALTER TABLE dream_proposals_new RENAME TO dream_proposals;
CREATE INDEX dream_proposals_key ON dream_proposals(account_id,key,decided_at);
CREATE INDEX dream_proposals_owner ON dream_proposals(account_id,status,id);

CREATE TABLE dream_policy_new (
    id INTEGER PRIMARY KEY CHECK(id=1),
    image_limit INTEGER NOT NULL,
    video_limit INTEGER NOT NULL,
    unseen_limit INTEGER,
    hard_ceiling INTEGER,
    override TEXT CHECK (override IN ('', 'on', 'off')),
    image_idle_minutes INTEGER,
    image_switch_minutes INTEGER,
    video_idle_minutes INTEGER,
    version INTEGER NOT NULL DEFAULT 1
);
INSERT INTO dream_policy_new
SELECT id, image_limit, video_limit, unseen_limit, hard_ceiling, iif(override IN ('', 'on', 'off'), override, NULL),
    image_idle_minutes, image_switch_minutes, video_idle_minutes, version
FROM dream_policy;
DROP TABLE dream_policy;
ALTER TABLE dream_policy_new RENAME TO dream_policy;

CREATE INDEX dream_members_rating ON dream_members(rating_id);
CREATE INDEX dream_steers_media ON dream_steers(media_id);
