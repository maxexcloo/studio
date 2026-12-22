-- An undone change stays in a project's history, holding what it had changed the project to.
ALTER TABLE dream_project_versions ADD COLUMN undone INTEGER NOT NULL DEFAULT 0;
