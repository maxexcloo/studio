CREATE TABLE chat_recreations (
    media_id INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
    description TEXT NOT NULL,
    recreation TEXT NOT NULL CHECK(json_valid(recreation))
);
