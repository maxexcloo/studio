-- User-submitted interface and behaviour problem reports kept for administrator triage.
CREATE TABLE IF NOT EXISTS problem_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  screen TEXT NOT NULL DEFAULT '',
  route TEXT NOT NULL DEFAULT '',
  build TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  batch_id TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS problem_reports_created ON problem_reports(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS problem_reports_account ON problem_reports(account_id);
