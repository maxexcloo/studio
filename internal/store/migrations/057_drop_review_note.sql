-- No client sets an item's review note any longer; a report is its issue.
ALTER TABLE media DROP COLUMN review_note;
