-- When a waiting Dream resumes, where that time is known.
ALTER TABLE dream_accounts ADD COLUMN resumes_at INTEGER NOT NULL DEFAULT 0;
