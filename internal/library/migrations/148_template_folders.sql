-- Animate and change templates move to their new folders, and one with none gets a folder unless it
-- is a modifier or uncensored. The seeds move with them, so a built-in nobody edited still matches
-- its seed, and so do saved versions, so any can be restored.
CREATE TABLE template_group_moves (kind TEXT NOT NULL, was TEXT NOT NULL, now TEXT NOT NULL, PRIMARY KEY (kind, was));
INSERT INTO template_group_moves VALUES
    ('animate', '', 'Action & Story'),
    ('animate', 'Acting', 'People'),
    ('animate', 'Action', 'Action & Story'),
    ('animate', 'Clean Up', 'Action & Story'),
    ('animate', 'Everyday', 'Action & Story'),
    ('animate', 'Film', 'Action & Story'),
    ('animate', 'Lighting & Weather', 'Action & Story'),
    ('animate', 'Outfit & Setting', 'Action & Story'),
    ('animate', 'Pose & Action', 'Action & Story'),
    ('animate', 'Reframe', 'Action & Story'),
    ('animate', 'Style', 'Social & Creative'),
    ('animate', 'Surprise', 'Action & Story'),
    ('change', '', 'Style'),
    ('change', 'Acting', 'Outfit & Pose'),
    ('change', 'Action', 'Outfit & Pose'),
    ('change', 'Camera', 'Scene'),
    ('change', 'Clean Up', 'Fix'),
    ('change', 'Everyday', 'Outfit & Pose'),
    ('change', 'Film', 'Style'),
    ('change', 'Lighting & Weather', 'Scene'),
    ('change', 'Outfit & Setting', 'Outfit & Pose'),
    ('change', 'Pose & Action', 'Outfit & Pose'),
    ('change', 'Reframe', 'Scene'),
    ('change', 'Surprise', 'Outfit & Pose');

-- The places that were with outfits go to Scene, as Reframe does.
UPDATE library_items SET data = json_set(data, '$.group', (SELECT m.now FROM template_group_moves m WHERE m.kind = data ->> '$.kind' AND m.was = CASE WHEN id IN ('change:back-lane', 'change:grand-hall', 'change:lived-in-room', 'change:new-setting', 'change:station', 'change:waters-edge') AND data ->> '$.group' = 'Outfit & Setting' THEN 'Reframe' ELSE coalesce(data ->> '$.group', '') END))
WHERE kind = 'styles' AND EXISTS (SELECT 1 FROM template_group_moves m WHERE m.kind = data ->> '$.kind' AND m.was = CASE WHEN id IN ('change:back-lane', 'change:grand-hall', 'change:lived-in-room', 'change:new-setting', 'change:station', 'change:waters-edge') AND data ->> '$.group' = 'Outfit & Setting' THEN 'Reframe' ELSE coalesce(data ->> '$.group', '') END)
    AND (coalesce(data ->> '$.group', '') <> '' OR NOT coalesce(data ->> '$.modifier', 0) AND NOT uncensored);

UPDATE library_item_versions SET data = json_set(data, '$.group', (SELECT m.now FROM template_group_moves m WHERE m.kind = data ->> '$.kind' AND m.was = CASE WHEN id IN ('change:back-lane', 'change:grand-hall', 'change:lived-in-room', 'change:new-setting', 'change:station', 'change:waters-edge') AND data ->> '$.group' = 'Outfit & Setting' THEN 'Reframe' ELSE coalesce(data ->> '$.group', '') END))
WHERE kind = 'styles' AND EXISTS (SELECT 1 FROM template_group_moves m WHERE m.kind = data ->> '$.kind' AND m.was = CASE WHEN id IN ('change:back-lane', 'change:grand-hall', 'change:lived-in-room', 'change:new-setting', 'change:station', 'change:waters-edge') AND data ->> '$.group' = 'Outfit & Setting' THEN 'Reframe' ELSE coalesce(data ->> '$.group', '') END)
    AND (coalesce(data ->> '$.group', '') <> '' OR NOT coalesce(data ->> '$.modifier', 0) AND NOT uncensored);

UPDATE library_style_seeds SET entry = json_set(entry, '$.data.group', (SELECT m.now FROM template_group_moves m WHERE m.kind = entry ->> '$.data.kind' AND m.was = CASE WHEN id IN ('change:back-lane', 'change:grand-hall', 'change:lived-in-room', 'change:new-setting', 'change:station', 'change:waters-edge') AND entry ->> '$.data.group' = 'Outfit & Setting' THEN 'Reframe' ELSE coalesce(entry ->> '$.data.group', '') END))
WHERE EXISTS (SELECT 1 FROM template_group_moves m WHERE m.kind = entry ->> '$.data.kind' AND m.was = CASE WHEN id IN ('change:back-lane', 'change:grand-hall', 'change:lived-in-room', 'change:new-setting', 'change:station', 'change:waters-edge') AND entry ->> '$.data.group' = 'Outfit & Setting' THEN 'Reframe' ELSE coalesce(entry ->> '$.data.group', '') END)
    AND (coalesce(entry ->> '$.data.group', '') <> '' OR NOT coalesce(entry ->> '$.data.modifier', 0) AND NOT coalesce(entry ->> '$.uncensored', 0));

DROP TABLE template_group_moves;
