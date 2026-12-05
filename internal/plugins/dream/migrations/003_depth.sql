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
