CREATE INDEX IF NOT EXISTS shares_chats_account ON shares_chats(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS shares_runs_created ON shares_runs(created_at);
