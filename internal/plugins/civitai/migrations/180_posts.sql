-- What an account posted to Civitai from Studio: the items, as JSON IDs in the post's order, and the post
-- they became (0 until Civitai says). Uploads are the files' names on Civitai, kept before the post is asked
-- for, so one whose answer never came can be looked for rather than made again. Username is the Civitai
-- account it is on. One post is sent at a time.
CREATE TABLE civitai_posts (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    civitai_id INTEGER NOT NULL DEFAULT 0,
    username TEXT NOT NULL,
    media TEXT NOT NULL,
    uploads TEXT NOT NULL DEFAULT '[]',
    title TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL CHECK(state IN ('sending','draft','published','failed','unsure')),
    problem TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
);
CREATE INDEX civitai_posts_account ON civitai_posts(account_id,id);
CREATE UNIQUE INDEX civitai_posts_sending ON civitai_posts(account_id) WHERE state='sending';
