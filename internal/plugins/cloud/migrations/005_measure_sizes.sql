-- Cloud results recorded the size asked for, not the file's; a zero size is measured from the file at start.
UPDATE media SET width = 0, height = 0 WHERE model LIKE 'grok-imagine-%';
