-- migration: 001_dream.sql
CREATE TABLE dream_accounts (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    paused INTEGER NOT NULL DEFAULT 1,
    format TEXT NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'paused',
    error TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE dream_cards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    format TEXT NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    prompt TEXT NOT NULL,
    reason TEXT NOT NULL,
    source_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    parent_card INTEGER REFERENCES dream_cards(id) ON DELETE SET NULL,
    verdict TEXT NOT NULL DEFAULT '',
    rating_id INTEGER REFERENCES taste_ratings(id) ON DELETE SET NULL,
    error TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    decided_at INTEGER
);
CREATE INDEX dream_cards_feed ON dream_cards(account_id,status,id);
CREATE TABLE dream_jobs (
    card_id INTEGER NOT NULL REFERENCES dream_cards(id) ON DELETE CASCADE,
    job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
    active INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX dream_jobs_card ON dream_jobs(card_id,job_id);
CREATE TABLE dream_quota (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    kind TEXT NOT NULL,
    extra INTEGER NOT NULL,
    PRIMARY KEY(account_id,day,kind)
);
-- migration: 002_parity.sql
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
-- migration: 003_depth.sql
-- Personal settings replace the single format, kind and provider: Dream mixes card formats itself.
ALTER TABLE dream_accounts ADD COLUMN settings TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(settings));
UPDATE dream_accounts SET settings=json_object(
    'images', json(CASE kind WHEN 'image' THEN 'true' ELSE 'false' END),
    'videos', json(CASE kind WHEN 'video' THEN 'true' ELSE 'false' END),
    'imageProvider', provider, 'videoProvider', provider);
ALTER TABLE dream_accounts DROP COLUMN format;
ALTER TABLE dream_accounts DROP COLUMN kind;
ALTER TABLE dream_accounts DROP COLUMN provider;

ALTER TABLE dream_cards ADD COLUMN members INTEGER NOT NULL DEFAULT 1;
UPDATE dream_cards SET members=CASE format WHEN 'pair' THEN 2 WHEN 'set' THEN 3 ELSE 1 END;
ALTER TABLE dream_cards ADD COLUMN source TEXT NOT NULL DEFAULT '';
ALTER TABLE dream_cards ADD COLUMN question TEXT NOT NULL DEFAULT '';
ALTER TABLE dream_cards ADD COLUMN inputs TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(inputs));
ALTER TABLE dream_cards ADD COLUMN pass_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE dream_cards ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
CREATE INDEX dream_cards_decided ON dream_cards(account_id,decided_at) WHERE status='decided';

ALTER TABLE dream_jobs ADD COLUMN label TEXT NOT NULL DEFAULT '';
ALTER TABLE dream_jobs ADD COLUMN request TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(request));

-- Each member's verdict, the media verdict it replaced, and Dream's own review of it.
CREATE TABLE dream_members (
    card_id INTEGER NOT NULL REFERENCES dream_cards(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    choice TEXT NOT NULL DEFAULT '' CHECK(choice IN ('','keep','like','pass')),
    previous_verdict TEXT,
    review_score INTEGER,
    review_note TEXT NOT NULL DEFAULT '',
    -- The taste rating accepting a discard added, which Undo takes back.
    rating_id INTEGER REFERENCES taste_ratings(id) ON DELETE SET NULL,
    -- Failed reviews, when the next may run, and when the review was made.
    review_attempts INTEGER NOT NULL DEFAULT 0,
    review_due INTEGER,
    reviewed_at INTEGER,
    PRIMARY KEY(card_id,media_id)
);
CREATE INDEX dream_members_media ON dream_members(media_id);

-- More Like This steers the next new image ideas toward a kept result.
CREATE TABLE dream_steers (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    card_id INTEGER NOT NULL REFERENCES dream_cards(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    remaining INTEGER NOT NULL
);

ALTER TABLE dream_projects ADD COLUMN options TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(options));
ALTER TABLE dream_projects ADD COLUMN favoured INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dream_project_versions ADD COLUMN options TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(options));
ALTER TABLE dream_project_versions ADD COLUMN favoured INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dream_project_versions ADD COLUMN changed_by TEXT NOT NULL DEFAULT 'you';
ALTER TABLE dream_project_versions ADD COLUMN why TEXT NOT NULL DEFAULT '';
ALTER TABLE dream_project_versions ADD COLUMN changed_at INTEGER NOT NULL DEFAULT 0;

ALTER TABLE dream_proposals ADD COLUMN kind TEXT NOT NULL DEFAULT 'project';
ALTER TABLE dream_proposals ADD COLUMN key TEXT NOT NULL DEFAULT '';
ALTER TABLE dream_proposals ADD COLUMN title TEXT NOT NULL DEFAULT '';
ALTER TABLE dream_proposals ADD COLUMN why TEXT NOT NULL DEFAULT '';
ALTER TABLE dream_proposals ADD COLUMN evidence TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(evidence));
ALTER TABLE dream_proposals ADD COLUMN reason TEXT NOT NULL DEFAULT '';
ALTER TABLE dream_proposals ADD COLUMN decided_at INTEGER;
-- Who proposed it (you, chat or dream), which an accepted change records.
ALTER TABLE dream_proposals ADD COLUMN proposed_by TEXT NOT NULL DEFAULT 'you';
CREATE INDEX dream_proposals_key ON dream_proposals(account_id,key,decided_at);

-- When Dream last looked for automatic proposals for each account, and a deferred batch's due time.
CREATE TABLE dream_inbox_runs (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    ran_at INTEGER NOT NULL,
    due_at INTEGER
);
CREATE INDEX dream_inbox_due ON dream_inbox_runs(due_at) WHERE due_at IS NOT NULL;

-- Unset policy columns take the defaults in policy.go.
ALTER TABLE dream_policy ADD COLUMN unseen_limit INTEGER;
ALTER TABLE dream_policy ADD COLUMN hard_ceiling INTEGER;
ALTER TABLE dream_policy ADD COLUMN override TEXT;
ALTER TABLE dream_policy ADD COLUMN image_idle_minutes INTEGER;
ALTER TABLE dream_policy ADD COLUMN image_switch_minutes INTEGER;
ALTER TABLE dream_policy ADD COLUMN video_idle_minutes INTEGER;
-- migration: 004_settings.sql
-- Where Work Runs replaced each account's Dream providers and video length.
UPDATE dream_accounts SET settings=json_remove(settings,'$.imageProvider','$.videoProvider','$.videoSeconds');

-- Each save of the policy counts up its version, so an edit can name the version it read.
ALTER TABLE dream_policy ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
-- migration: 005_screen.sql
-- Who decided a card: you, or Dream when its screen passed a comparison as too similar.
ALTER TABLE dream_cards ADD COLUMN decided_by TEXT NOT NULL DEFAULT 'you';
-- migration: 006_project_refs.sql
-- Dream results name the project their card followed.
UPDATE jobs SET origin_ref = CAST(c.project_id AS TEXT)
FROM dream_jobs d JOIN dream_cards c ON c.id = d.card_id WHERE d.job_id = jobs.id AND c.project_id IS NOT NULL;
UPDATE media SET origin_ref = CAST(c.project_id AS TEXT)
FROM dream_cards c WHERE media.set_id = 'dream:' || c.id AND c.project_id IS NOT NULL;
-- migration: 007_card_references.sql
-- Deleting an item or a card looks up the cards that reference it.
CREATE INDEX dream_cards_source ON dream_cards(source_id);
CREATE INDEX dream_cards_parent ON dream_cards(parent_card);
-- migration: 008_visit_since.sql
-- When the visit before the current one ended, so results made since show as new.
ALTER TABLE dream_visits ADD COLUMN since INTEGER;
-- migration: 009_drop_legacy.sql
-- Dream no longer shows or counts the previous app's imported history.
-- migration: 010_drop_quota.sql
DROP TABLE dream_quota;
-- migration: 011_constraints.sql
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
-- migration: 012_epoch_day.sql
-- Quota resets name their day as an epoch day, as usage statistics do, and a job's request is kept on the job.
CREATE TABLE dream_quota_resets_new (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    day INTEGER NOT NULL,
    kind TEXT NOT NULL,
    last_job_id INTEGER NOT NULL,
    PRIMARY KEY(account_id,day,kind)
);
INSERT INTO dream_quota_resets_new SELECT account_id, unixepoch(day) / 86400, kind, last_job_id FROM dream_quota_resets;
DROP TABLE dream_quota_resets;
ALTER TABLE dream_quota_resets_new RENAME TO dream_quota_resets;
ALTER TABLE dream_jobs DROP COLUMN request;
-- migration: 013_fields.sql
-- A card's review is the person's; a member's is Dream's AI review against the project brief.
ALTER TABLE dream_cards RENAME COLUMN review_score TO person_score;
ALTER TABLE dream_cards RENAME COLUMN review_note TO person_note;
ALTER TABLE dream_members RENAME COLUMN review_score TO ai_score;
ALTER TABLE dream_members RENAME COLUMN review_note TO ai_note;
ALTER TABLE dream_members RENAME COLUMN review_attempts TO ai_attempts;
ALTER TABLE dream_members RENAME COLUMN review_due TO ai_due;
ALTER TABLE dream_members RENAME COLUMN reviewed_at TO ai_reviewed_at;

-- A comparison's axis and subject are read by query. The idea repeated the card's source, and the
-- models and seed its jobs hold.
ALTER TABLE dream_cards ADD COLUMN axis TEXT NOT NULL DEFAULT '';
ALTER TABLE dream_cards ADD COLUMN subject TEXT NOT NULL DEFAULT '';
UPDATE dream_cards SET axis = coalesce(inputs->>'axis', ''), subject = coalesce(inputs->>'subject', ''),
    inputs = json_remove(inputs, '$.idea', '$.axis', '$.subject', '$.models', '$.seed');

ALTER TABLE dream_projects ADD COLUMN local_taste INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dream_project_versions ADD COLUMN local_taste INTEGER NOT NULL DEFAULT 0;
UPDATE dream_projects SET local_taste = coalesce(options->>'localTaste', 0), options = json_remove(options, '$.localTaste');
UPDATE dream_project_versions SET local_taste = coalesce(options->>'localTaste', 0), options = json_remove(options, '$.localTaste');

-- Allowed sizes split by kind; the sizes the app offered for videos become video sizes.
CREATE TEMP TABLE video_sizes(size TEXT PRIMARY KEY);
INSERT INTO video_sizes VALUES ('848x480'), ('480x848'), ('480x480'), ('640x480'), ('480x640'),
    ('1280x720'), ('720x1280'), ('720x720'), ('960x720'), ('720x960'),
    ('1920x1088'), ('1088x1920'), ('1088x1088'), ('1440x1088'), ('1088x1440');
UPDATE dream_projects SET options = json_set(options, '$.constraints.resolutions', json_object(
    'image', json((SELECT json_group_array(value) FROM json_each(options, '$.constraints.resolutions') WHERE value NOT IN (SELECT size FROM video_sizes))),
    'video', json((SELECT json_group_array(value) FROM json_each(options, '$.constraints.resolutions') WHERE value IN (SELECT size FROM video_sizes)))))
WHERE json_type(options, '$.constraints.resolutions') = 'array';
UPDATE dream_project_versions SET options = json_set(options, '$.constraints.resolutions', json_object(
    'image', json((SELECT json_group_array(value) FROM json_each(options, '$.constraints.resolutions') WHERE value NOT IN (SELECT size FROM video_sizes))),
    'video', json((SELECT json_group_array(value) FROM json_each(options, '$.constraints.resolutions') WHERE value IN (SELECT size FROM video_sizes)))))
WHERE json_type(options, '$.constraints.resolutions') = 'array';
UPDATE dream_proposals SET body = json_set(body, '$.constraints.resolutions', json_object(
    'image', json((SELECT json_group_array(value) FROM json_each(body, '$.constraints.resolutions') WHERE value NOT IN (SELECT size FROM video_sizes))),
    'video', json((SELECT json_group_array(value) FROM json_each(body, '$.constraints.resolutions') WHERE value IN (SELECT size FROM video_sizes)))))
WHERE json_type(body, '$.constraints.resolutions') = 'array';
DROP TABLE video_sizes;
-- migration: 014_sets.sql
-- A card owns the staged set its results join, which Studio's migration named by its ID.
ALTER TABLE dream_cards ADD COLUMN set_id INTEGER REFERENCES sets(id) ON DELETE SET NULL;
CREATE INDEX dream_cards_set ON dream_cards(set_id) WHERE set_id IS NOT NULL;
UPDATE dream_cards SET set_id = s.id FROM sets s
WHERE s.account_id = dream_cards.account_id AND s.origin = 'dream' AND s.origin_ref = CAST(dream_cards.id AS TEXT)
    AND s.origin_ref <> ''; -- lets the lookup use sets_named
UPDATE sets SET origin_ref = '' WHERE origin = 'dream';
-- migration: 015_star_hide.sql
UPDATE dream_members SET previous_verdict = CASE previous_verdict WHEN 'like' THEN 'star' WHEN 'dislike' THEN 'hide' ELSE previous_verdict END;
-- migration: 016_reruns.sql
ALTER TABLE dream_jobs ADD COLUMN rerun INTEGER NOT NULL DEFAULT 0;
-- migration: 017_change_cards.sql
-- Cards may change a kept image with a Library change template.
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
    person_score INTEGER,
    person_note TEXT NOT NULL DEFAULT '',
    project_id INTEGER REFERENCES dream_projects(id) ON DELETE SET NULL,
    members INTEGER NOT NULL DEFAULT 1,
    source TEXT NOT NULL DEFAULT 'explore' CHECK (source IN
        ('explore', 'taste', 'project', 'steer', 'comparison', 'series', 'revisit', 'change', 'remaster', 'animate', 'extend', 'love')),
    question TEXT NOT NULL DEFAULT '',
    inputs TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(inputs)),
    pass_reason TEXT NOT NULL DEFAULT '' CHECK (pass_reason IN ('', 'taste', 'similar', 'glitch', 'skip')),
    attempts INTEGER NOT NULL DEFAULT 0,
    decided_by TEXT NOT NULL DEFAULT 'you' CHECK (decided_by IN ('you', 'dream')),
    axis TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL DEFAULT '',
    set_id INTEGER REFERENCES sets(id) ON DELETE SET NULL
);
INSERT INTO dream_cards_new (id, account_id, format, kind, status, prompt, reason, source_id, parent_card, verdict, rating_id, error,
    created_at, decided_at, provider, notes, person_score, person_note, project_id, members, source, question, inputs, pass_reason,
    attempts, decided_by, axis, subject, set_id)
SELECT id, account_id, format, kind, status, prompt, reason, source_id, parent_card, verdict, rating_id, error,
    created_at, decided_at, provider, notes, person_score, person_note, project_id, members, source, question, inputs, pass_reason,
    attempts, decided_by, axis, subject, set_id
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
CREATE INDEX dream_cards_set ON dream_cards(set_id) WHERE set_id IS NOT NULL;
CREATE INDEX dream_cards_source ON dream_cards(source_id);
-- migration: 018_one_switch.sql
-- Pause is Dream's only switch: an account that had turned Dream off is paused instead.
UPDATE dream_accounts SET paused=1, status='paused' WHERE json_extract(settings,'$.enabled') = 0;
UPDATE dream_accounts SET settings=json_remove(settings,'$.enabled');
-- migration: 019_drop_policy.sql
-- Studio's own migration moved the policy into the Dream plugin's settings.
DROP TABLE IF EXISTS dream_policy;
-- migration: 020_retire_moss_glitches.sql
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
-- migration: 021_retire_moss_eight_steps.sql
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
-- migration: 022_drop_person_review.sql
ALTER TABLE dream_cards DROP COLUMN person_score;
ALTER TABLE dream_cards DROP COLUMN person_note;
-- migration: 023_drop_project_person.sql
UPDATE dream_projects SET options=json_remove(options,'$.person');
UPDATE dream_project_versions SET options=json_remove(options,'$.person');
-- migration: 024_resumes_at.sql
-- When a waiting Dream resumes, where that time is known.
ALTER TABLE dream_accounts ADD COLUMN resumes_at INTEGER NOT NULL DEFAULT 0;
-- migration: 025_exploration_levels.sql
-- Dream's exploration levels are Familiar, Balanced and Exploratory.
UPDATE dream_accounts SET settings=json_set(settings,'$.exploration',
    CASE settings->>'exploration' WHEN 'adaptive' THEN 'balanced' ELSE 'exploratory' END)
WHERE settings->>'exploration' IN ('adaptive','adventurous');
-- migration: 026_chats.sql
-- The chats attached to a project: each keeps to its brief, and its ideas draw on what the chat's results were liked for.
CREATE TABLE dream_chats (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    chat_id TEXT NOT NULL,
    project_id INTEGER NOT NULL REFERENCES dream_projects(id) ON DELETE CASCADE,
    PRIMARY KEY (account_id, chat_id)
);
CREATE INDEX dream_chats_project ON dream_chats(project_id);
-- migration: 027_history.sql
-- An undone change stays in a project's history, holding what it had changed the project to.
ALTER TABLE dream_project_versions ADD COLUMN undone INTEGER NOT NULL DEFAULT 0;
-- migration: 028_quality.sql
-- Dream's own check of each image it made, each mark from 1 (ruined) to 10 (faultless). The model,
-- settings, LoRAs and prompt that made the image stay on its media row.
CREATE TABLE dream_quality (
    media_id INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
    artefacts INTEGER,
    anatomy INTEGER,
    lettering INTEGER,
    sharpness INTEGER,
    composition INTEGER,
    adherence INTEGER,
    note TEXT NOT NULL DEFAULT '',
    -- Failed checks, when the next may run, and when the check was made.
    attempts INTEGER NOT NULL DEFAULT 0,
    due INTEGER,
    scored_at INTEGER
);
-- migration: 029_placement.sql
-- How naturally the image's people rest on, in and beside things, from 1 to 10, and what was wrong
-- with it when it marked poorly. Images checked before this have neither.
ALTER TABLE dream_quality ADD COLUMN placement INTEGER;
ALTER TABLE dream_quality ADD COLUMN placement_fault TEXT NOT NULL DEFAULT '';
-- migration: 030_broader_suggestions.sql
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
-- migration: 031_sources.sql
-- What was added to a project from Civitai, Reddit or the gallery: the items imported for it, or
-- the LoRA or model it brought, and what Studio made of it. Removing one keeps what it brought.
CREATE TABLE dream_project_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    project_id INTEGER NOT NULL REFERENCES dream_projects(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('image','video','post','lora','model')),
    site TEXT NOT NULL CHECK(site IN ('gallery','civitai','reddit')),
    title TEXT NOT NULL DEFAULT '',
    link TEXT NOT NULL DEFAULT '',
    media TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(media)),
    name TEXT NOT NULL DEFAULT '',
    picture TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
);
CREATE INDEX dream_project_sources_project ON dream_project_sources(project_id, id);
-- migration: 032_source_tries.sql
-- A source whose LoRA was still downloading when it was added is tried once its record lands.
ALTER TABLE dream_project_sources ADD COLUMN waiting INTEGER NOT NULL DEFAULT 0;
CREATE INDEX dream_project_sources_waiting ON dream_project_sources(account_id) WHERE waiting;
-- migration: 033_learn_from.sql
-- Learning from Civitai and from Reddit are separate choices, both starting as the one they replace.
UPDATE dream_accounts SET settings=json_remove(json_set(settings,
    '$.learnCivitai',json(iif(settings->>'browsing','true','false')),
    '$.learnReddit',json(iif(settings->>'browsing','true','false'))),'$.browsing')
WHERE settings->>'browsing' IS NOT NULL;
-- migration: 034_project_shapes.sql
-- Projects keep to a shape rather than an exact ratio.
UPDATE dream_projects SET options = json_set(options, '$.constraints.aspects', json((
    SELECT json_group_array(shape) FROM (
        SELECT DISTINCT CASE
            WHEN value IN ('3:2', '4:3', '16:9') THEN 'landscape'
            WHEN value IN ('2:3', '3:4', '4:5', '9:16') THEN 'portrait'
            ELSE value END AS shape
        FROM json_each(options, '$.constraints.aspects')))))
WHERE json_type(options, '$.constraints.aspects') = 'array';
UPDATE dream_project_versions SET options = json_set(options, '$.constraints.aspects', json((
    SELECT json_group_array(shape) FROM (
        SELECT DISTINCT CASE
            WHEN value IN ('3:2', '4:3', '16:9') THEN 'landscape'
            WHEN value IN ('2:3', '3:4', '4:5', '9:16') THEN 'portrait'
            ELSE value END AS shape
        FROM json_each(options, '$.constraints.aspects')))))
WHERE json_type(options, '$.constraints.aspects') = 'array';
UPDATE dream_proposals SET body = json_set(body, '$.constraints.aspects', json((
    SELECT json_group_array(shape) FROM (
        SELECT DISTINCT CASE
            WHEN value IN ('3:2', '4:3', '16:9') THEN 'landscape'
            WHEN value IN ('2:3', '3:4', '4:5', '9:16') THEN 'portrait'
            ELSE value END AS shape
        FROM json_each(body, '$.constraints.aspects')))))
WHERE json_type(body, '$.constraints.aspects') = 'array';
-- migration: 035_idea_lists.sql
-- An account's own version of a list Dream draws new ideas from, kept only where it differs from
-- the shipped one.
CREATE TABLE dream_idea_lists (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    list TEXT NOT NULL,
    entries TEXT NOT NULL CHECK(json_valid(entries)),
    PRIMARY KEY(account_id, list)
);
-- migration: 036_kept_cards.sql
-- A near-twin the person brought back to the deck, which Dream doesn't hold back again.
ALTER TABLE dream_cards ADD COLUMN kept INTEGER NOT NULL DEFAULT 0;
-- migration: 037_drop_idea_lists.sql
DROP TABLE dream_idea_lists;
-- migration: 038_quality_indexes.sql
CREATE INDEX IF NOT EXISTS dream_quality_scored ON dream_quality(scored_at) WHERE scored_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS dream_quality_due ON dream_quality(due) WHERE due IS NOT NULL;
-- migration: 039_undone_at.sql
-- When a decided card was undone back to ready, so it returns to the top of the deck across reloads.
ALTER TABLE dream_cards ADD COLUMN undone_at INTEGER;
CREATE INDEX dream_cards_undone ON dream_cards(account_id, undone_at DESC) WHERE status = 'ready' AND undone_at IS NOT NULL;
