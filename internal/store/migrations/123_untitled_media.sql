-- Marks every item without a title for Studio to title when it starts, as it titles new ones.
UPDATE media SET title_auto = 1 WHERE title = '';
