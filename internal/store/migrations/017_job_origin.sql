ALTER TABLE jobs ADD COLUMN origin TEXT NOT NULL DEFAULT '' CHECK (origin IN ('', 'chat', 'dream'));
