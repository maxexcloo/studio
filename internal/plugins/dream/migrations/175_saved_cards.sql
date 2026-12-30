-- Cards may come from what the person saved on an outside site.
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
    project_id INTEGER REFERENCES dream_projects(id) ON DELETE SET NULL,
    members INTEGER NOT NULL DEFAULT 1,
    source TEXT NOT NULL DEFAULT 'explore' CHECK (source IN
        ('explore', 'taste', 'project', 'steer', 'comparison', 'series', 'revisit', 'change', 'remaster', 'animate', 'extend', 'love', 'character', 'saved')),
    question TEXT NOT NULL DEFAULT '',
    inputs TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(inputs)),
    pass_reason TEXT NOT NULL DEFAULT '' CHECK (pass_reason IN ('', 'taste', 'similar', 'glitch', 'skip')),
    attempts INTEGER NOT NULL DEFAULT 0,
    decided_by TEXT NOT NULL DEFAULT 'you' CHECK (decided_by IN ('you', 'dream')),
    axis TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL DEFAULT '',
    set_id INTEGER REFERENCES sets(id) ON DELETE SET NULL,
    undone_at INTEGER
);
INSERT INTO dream_cards_new (id, account_id, format, kind, status, prompt, reason, source_id, parent_card, verdict, rating_id, error,
    created_at, decided_at, provider, project_id, members, source, question, inputs, pass_reason, attempts, decided_by, axis,
    subject, set_id, undone_at)
SELECT id, account_id, format, kind, status, prompt, reason, source_id, parent_card, verdict, rating_id, error,
    created_at, decided_at, provider, project_id, members, source, question, inputs, pass_reason, attempts, decided_by, axis,
    subject, set_id, undone_at
FROM dream_cards;
DELETE FROM sqlite_sequence WHERE name = 'dream_cards_new';
INSERT INTO sqlite_sequence SELECT 'dream_cards_new', seq FROM sqlite_sequence WHERE name = 'dream_cards';
DROP TABLE dream_cards;
ALTER TABLE dream_cards_new RENAME TO dream_cards;
CREATE INDEX dream_cards_characters ON dream_cards(account_id,status) WHERE source='character';
CREATE INDEX dream_cards_decided ON dream_cards(account_id,decided_at) WHERE status='decided';
CREATE INDEX dream_cards_feed ON dream_cards(account_id,status,id);
CREATE INDEX dream_cards_parent ON dream_cards(parent_card);
CREATE INDEX dream_cards_project ON dream_cards(account_id,project_id,id) WHERE project_id IS NOT NULL;
CREATE INDEX dream_cards_rating ON dream_cards(rating_id);
CREATE INDEX dream_cards_saved ON dream_cards(account_id,status) WHERE source='saved';
CREATE INDEX dream_cards_set ON dream_cards(set_id) WHERE set_id IS NOT NULL;
CREATE INDEX dream_cards_source ON dream_cards(source_id);
CREATE INDEX dream_cards_undone ON dream_cards(account_id, undone_at DESC) WHERE status = 'ready' AND undone_at IS NOT NULL;
