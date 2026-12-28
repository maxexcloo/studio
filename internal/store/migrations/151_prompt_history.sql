-- The steps a prompt took from where it began to what was sent, kept with the job and then its results.
ALTER TABLE jobs ADD COLUMN prompt_history TEXT NOT NULL DEFAULT '[]';
ALTER TABLE media ADD COLUMN prompt_history TEXT NOT NULL DEFAULT '[]';
