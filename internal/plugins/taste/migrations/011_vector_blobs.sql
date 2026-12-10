-- Vectors are stored as media_vectors stores them, in little-endian float32s. The cached JSON
-- vectors are dropped and refilled as Taste reads them.
DROP TABLE taste_vectors;
CREATE TABLE taste_vectors (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value BLOB NOT NULL,
    PRIMARY KEY (account_id, key)
);
