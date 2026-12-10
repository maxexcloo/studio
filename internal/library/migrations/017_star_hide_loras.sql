ALTER TABLE library_lora_ratings RENAME TO old_lora_ratings;
CREATE TABLE library_lora_ratings (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    rating TEXT NOT NULL CHECK (rating IN ('star','hide')),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, name)
) WITHOUT ROWID;
INSERT INTO library_lora_ratings SELECT account_id, name, CASE rating WHEN 'like' THEN 'star' ELSE 'hide' END, updated_at FROM old_lora_ratings;
DROP TABLE old_lora_ratings;
