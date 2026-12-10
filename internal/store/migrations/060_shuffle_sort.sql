-- The Random and Variety sorts merge into Shuffle, which orders as Variety did.
UPDATE gallery_views SET filters = json_set(filters, '$.sort', 'shuffle') WHERE filters->>'$.sort' IN ('random', 'variety');
