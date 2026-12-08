-- When the visit before the current one ended, so results made since show as new.
ALTER TABLE dream_visits ADD COLUMN since INTEGER;
