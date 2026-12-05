CREATE TABLE taste_profiles (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    value TEXT NOT NULL CHECK (json_valid(value) AND json_type(value)='object')
);
