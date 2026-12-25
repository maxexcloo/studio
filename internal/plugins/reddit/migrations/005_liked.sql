-- The default collection is named as the screens name it: Liked.
UPDATE OR IGNORE reddit_bookmarks SET list='Liked' WHERE list='Saved';
DELETE FROM reddit_bookmarks WHERE list='Saved';
