-- The words the gallery's search index holds, for finding the one a misspelt search word meant.
CREATE VIRTUAL TABLE media_search_vocab USING fts5vocab(media_search, row);
