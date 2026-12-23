-- Sessions last until the person signs out: the column holds when each was last used instead of
-- when it ends. One already past its end stays ended.
DELETE FROM sessions WHERE expires_at <= unixepoch();
ALTER TABLE sessions RENAME COLUMN expires_at TO used_at;
UPDATE sessions SET used_at = min(used_at - 604800, unixepoch());
