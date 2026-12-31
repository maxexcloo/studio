-- The words Taste always includes that a job's request goes against, which whatever writes its prompt again as it
-- runs leaves out too.
ALTER TABLE jobs ADD COLUMN set_aside TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(set_aside));
