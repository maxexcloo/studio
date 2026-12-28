-- Bulk drafts turn off by their count alone; an upgrade left at the old "off" was read as unset.
UPDATE account_preferences SET value = json_remove(value, '$.draftBulkImages') WHERE value->>'$.draftBulkImages' = 'off';
