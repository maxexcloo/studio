-- Sessions end a week after their last use; existing ones end within a week unless used.
UPDATE sessions SET expires_at = min(expires_at, unixepoch() + 604800);
