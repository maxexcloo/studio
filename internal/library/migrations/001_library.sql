CREATE TABLE library_items (
    owner_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    data TEXT NOT NULL CHECK(json_valid(data)),
    uncensored INTEGER NOT NULL,
    version INTEGER NOT NULL CHECK(version > 0),
    PRIMARY KEY(owner_id,kind,id)
);
CREATE TABLE library_seeded (id INTEGER PRIMARY KEY CHECK(id=1));

CREATE TABLE library_proposals (
    id TEXT PRIMARY KEY,
    owner_id INTEGER NOT NULL REFERENCES accounts(id),
    entry TEXT NOT NULL CHECK(json_valid(entry)),
    status TEXT NOT NULL CHECK(status IN ('pending','accepted','declined')),
    version INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX library_proposals_owner ON library_proposals(owner_id,status,created_at);
