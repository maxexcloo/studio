-- An item's suggestions for each menu and direction, kept with it until it is deleted. context_hash
-- sums up the context they were written from (steadyContext), which has them written again once it changes.
CREATE TABLE media_suggestions (
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    mode TEXT NOT NULL,
    context TEXT NOT NULL,
    steps_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(steps_json)),
    motion_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(motion_json)),
    context_hash INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (media_id, account_id, mode, context)
);
CREATE INDEX media_suggestions_account ON media_suggestions(account_id);
