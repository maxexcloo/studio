ALTER TABLE media ADD COLUMN issue TEXT NOT NULL DEFAULT '';
UPDATE media SET issue = review_note, review_note = '', review = 'reviewed' WHERE review = 'reported';
