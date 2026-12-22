-- The chats attached to a project: each keeps to its brief, and its ideas draw on what the chat's results were liked for.
CREATE TABLE dream_chats (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    chat_id TEXT NOT NULL,
    project_id INTEGER NOT NULL REFERENCES dream_projects(id) ON DELETE CASCADE,
    PRIMARY KEY (account_id, chat_id)
);
CREATE INDEX dream_chats_project ON dream_chats(project_id);
