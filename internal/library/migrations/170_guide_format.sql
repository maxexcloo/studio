-- A model family's guide says how it takes its prompts: the form they are written in, and whether its
-- clips hold people and places across a cut. Studio knew this of one family by its key; that family's
-- guide says it now, for anyone to edit. It keeps its words and its review.
UPDATE library_items SET data = json_set(data, '$.format', 'sections', '$.cuts', json('true')), version = version + 1,
    reviewed_version = CASE WHEN reviewed_version = version THEN version + 1 ELSE reviewed_version END
WHERE owner_id = 0 AND kind = 'guides' AND id = 'minimax_h3';
