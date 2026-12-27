CREATE TABLE storyboards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    brief TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX storyboards_owner ON storyboards(account_id, updated_at);

-- The saved characters a storyboard's shots are written for.
CREATE TABLE storyboard_characters (
    storyboard_id INTEGER NOT NULL REFERENCES storyboards(id) ON DELETE CASCADE,
    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    PRIMARY KEY (storyboard_id, character_id)
) WITHOUT ROWID;
CREATE INDEX storyboard_characters_character ON storyboard_characters(character_id);

-- A shot keeps its ID as it is edited and moved.
CREATE TABLE storyboard_shots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    storyboard_id INTEGER NOT NULL REFERENCES storyboards(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    prompt TEXT NOT NULL,
    camera TEXT NOT NULL,
    seconds INTEGER NOT NULL
);
CREATE INDEX storyboard_shots_order ON storyboard_shots(storyboard_id, position);

CREATE TABLE storyboard_shot_characters (
    shot_id INTEGER NOT NULL REFERENCES storyboard_shots(id) ON DELETE CASCADE,
    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    PRIMARY KEY (shot_id, character_id)
) WITHOUT ROWID;
CREATE INDEX storyboard_shot_characters_character ON storyboard_shot_characters(character_id);
