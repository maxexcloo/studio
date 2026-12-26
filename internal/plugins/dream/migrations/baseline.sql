CREATE TABLE dream_accounts (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    paused INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'paused',
    error TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 1,
    settings TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(settings)),
    resumes_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE dream_jobs (
    card_id INTEGER NOT NULL REFERENCES dream_cards(id) ON DELETE CASCADE,
    job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
    active INTEGER NOT NULL DEFAULT 1,
    label TEXT NOT NULL DEFAULT '',
    rerun INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX dream_jobs_card ON dream_jobs(card_id,job_id);

CREATE TABLE dream_projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    styles TEXT NOT NULL,
    avoid TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0,
    version INTEGER NOT NULL DEFAULT 1,
    options TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(options)),
    favoured INTEGER NOT NULL DEFAULT 0,
    local_taste INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX dream_projects_owner ON dream_projects(account_id,id);

CREATE TABLE dream_project_versions (
    project_id INTEGER NOT NULL REFERENCES dream_projects(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    styles TEXT NOT NULL,
    avoid TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    options TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(options)),
    favoured INTEGER NOT NULL DEFAULT 0,
    changed_by TEXT NOT NULL DEFAULT 'you',
    why TEXT NOT NULL DEFAULT '',
    changed_at INTEGER NOT NULL DEFAULT 0,
    local_taste INTEGER NOT NULL DEFAULT 0,
    undone INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(project_id,version)
);

CREATE TABLE dream_visits (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    visited_at INTEGER NOT NULL,
    since INTEGER
);

CREATE TABLE dream_allocations (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    image_limit INTEGER,
    video_limit INTEGER
);

CREATE TABLE dream_members (
    card_id INTEGER NOT NULL REFERENCES dream_cards(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    choice TEXT NOT NULL DEFAULT '' CHECK(choice IN ('','keep','like','pass')),
    previous_verdict TEXT,
    ai_score INTEGER,
    ai_note TEXT NOT NULL DEFAULT '',
    -- The taste rating accepting a discard added, which Undo takes back.
    rating_id INTEGER REFERENCES taste_ratings(id) ON DELETE SET NULL,
    -- Failed reviews, when the next may run, and when the review was made.
    ai_attempts INTEGER NOT NULL DEFAULT 0,
    ai_due INTEGER,
    ai_reviewed_at INTEGER,
    PRIMARY KEY(card_id,media_id)
);
CREATE INDEX dream_members_media ON dream_members(media_id);
CREATE INDEX dream_members_rating ON dream_members(rating_id);

CREATE TABLE dream_steers (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    card_id INTEGER NOT NULL REFERENCES dream_cards(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    remaining INTEGER NOT NULL
);
CREATE INDEX dream_steers_media ON dream_steers(media_id);

CREATE TABLE dream_inbox_runs (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    ran_at INTEGER NOT NULL,
    due_at INTEGER
);
CREATE INDEX dream_inbox_due ON dream_inbox_runs(due_at) WHERE due_at IS NOT NULL;

CREATE TABLE dream_quota_resets (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    day INTEGER NOT NULL,
    kind TEXT NOT NULL,
    last_job_id INTEGER NOT NULL,
    PRIMARY KEY(account_id,day,kind)
);

CREATE TABLE dream_cards (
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
    set_id INTEGER REFERENCES sets(id) ON DELETE SET NULL,
    kept INTEGER NOT NULL DEFAULT 0,
    undone_at INTEGER
);
CREATE INDEX dream_cards_decided ON dream_cards(account_id,decided_at) WHERE status='decided';
CREATE INDEX dream_cards_feed ON dream_cards(account_id,status,id);
CREATE INDEX dream_cards_parent ON dream_cards(parent_card);
CREATE INDEX dream_cards_project ON dream_cards(account_id,project_id,id) WHERE project_id IS NOT NULL;
CREATE INDEX dream_cards_rating ON dream_cards(rating_id);
CREATE INDEX dream_cards_set ON dream_cards(set_id) WHERE set_id IS NOT NULL;
CREATE INDEX dream_cards_source ON dream_cards(source_id);
CREATE INDEX dream_cards_undone ON dream_cards(account_id, undone_at DESC) WHERE status = 'ready' AND undone_at IS NOT NULL;

CREATE TABLE dream_chats (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    chat_id TEXT NOT NULL,
    project_id INTEGER NOT NULL REFERENCES dream_projects(id) ON DELETE CASCADE,
    PRIMARY KEY (account_id, chat_id)
);
CREATE INDEX dream_chats_project ON dream_chats(project_id);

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
    scored_at INTEGER,
    placement INTEGER,
    placement_fault TEXT NOT NULL DEFAULT ''
);
CREATE INDEX dream_quality_scored ON dream_quality(scored_at) WHERE scored_at IS NOT NULL;
CREATE INDEX dream_quality_due ON dream_quality(due) WHERE due IS NOT NULL;

CREATE TABLE dream_proposals (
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
CREATE INDEX dream_proposals_key ON dream_proposals(account_id,key,decided_at);
CREATE INDEX dream_proposals_owner ON dream_proposals(account_id,status,id);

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
    created_at INTEGER NOT NULL,
    waiting INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX dream_project_sources_project ON dream_project_sources(project_id, id);
CREATE INDEX dream_project_sources_waiting ON dream_project_sources(account_id) WHERE waiting;
