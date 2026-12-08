-- Apply Appearance Preferences is a prompt writers' instruction, which an earlier seed listed as a guide.
UPDATE library_items SET kind = 'templates' WHERE owner_id = 0 AND kind = 'guides' AND id = 'appearance-preferences';
UPDATE library_item_versions SET kind = 'templates' WHERE owner_id = 0 AND kind = 'guides' AND id = 'appearance-preferences';
