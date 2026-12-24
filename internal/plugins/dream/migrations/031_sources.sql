-- What was added to a project from Civitai, Reddit or the gallery: the items imported for it, or
-- the LoRA or model it brought, and what Studio made of it. Removing one keeps what it brought.
CREATE TABLE dream_project_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    project_id INTEGER NOT NULL REFERENCES dream_projects(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('image','video','post','lora','model')),
    site TEXT NOT NULL CHECK(site IN ('gallery','civitai','reddit')),
    title TEXT NOT NULL DEFAULT '',
    link TEXT NOT NULL DEFAULT '',
    media TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(media)),
    name TEXT NOT NULL DEFAULT '',
    picture TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
);
CREATE INDEX dream_project_sources_project ON dream_project_sources(project_id, id);
