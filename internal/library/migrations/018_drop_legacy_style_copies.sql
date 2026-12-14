-- The previous app's copies of the built-in styles, imported as legacy:<built-in ID>, listed each
-- built-in twice under one name. Its styles with no built-in counterpart stay.
CREATE TEMP TABLE legacy_style_copies AS
SELECT 'legacy:' || value AS id FROM json_each('["improve:candid","improve:cinematic","improve:concise",
    "improve:creative","improve:enhance","improve:fix","improve:illustration","improve:photographic",
    "improve:portrait","improve:structure","improve:tidy","animate:action","animate:atmosphere",
    "animate:cinematic","animate:dialogue","animate:living","animate:reaction","animate:reveal",
    "animate:sequence","animate:twist","change:wider","change:relight","change:expression",
    "change:hairstyle","change:add-prop","change:time-season-weather","change:simple-background",
    "change:new-angle","change:new-action","change:new-pose","change:closer-shot","change:new-setting",
    "change:new-outfit-and-place","change:wardrobe-swap","change:new-visual-treatment",
    "change:photographic-realism","change:remove-distraction","change:repair-detail"]');
DELETE FROM library_item_versions WHERE kind = 'styles' AND id IN (SELECT id FROM legacy_style_copies);
DELETE FROM library_items WHERE kind = 'styles' AND id IN (SELECT id FROM legacy_style_copies);
DELETE FROM library_proposals WHERE json_extract(entry, '$.kind') = 'styles'
    AND json_extract(entry, '$.id') IN (SELECT id FROM legacy_style_copies);
DROP TABLE legacy_style_copies;
