-- What an account's liked and disliked work has in common, grouped by meaning (themes.go): a JSON
-- grouping made again from its ratings and creations, so nothing here needs keeping.
CREATE TABLE taste_themes (
  account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  value TEXT NOT NULL,
  due_at INTEGER NOT NULL
) STRICT;
