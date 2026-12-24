-- A source whose LoRA was still downloading when it was added is tried once its record lands.
ALTER TABLE dream_project_sources ADD COLUMN waiting INTEGER NOT NULL DEFAULT 0;
CREATE INDEX dream_project_sources_waiting ON dream_project_sources(account_id) WHERE waiting;
