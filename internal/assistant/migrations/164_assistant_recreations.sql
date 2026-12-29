-- Recreations are the assistant's, so they are kept with Chat off. A Studio that has run Chat has
-- the table already, under the name it keeps.
CREATE TABLE IF NOT EXISTS chat_recreations (
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    model TEXT NOT NULL,
    description TEXT NOT NULL,
    recreation TEXT NOT NULL CHECK(json_valid(recreation)),
    PRIMARY KEY (media_id, model)
);
