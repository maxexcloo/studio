-- A card's review is the person's; a member's is Dream's AI review against the project brief.
ALTER TABLE dream_cards RENAME COLUMN review_score TO person_score;
ALTER TABLE dream_cards RENAME COLUMN review_note TO person_note;
ALTER TABLE dream_members RENAME COLUMN review_score TO ai_score;
ALTER TABLE dream_members RENAME COLUMN review_note TO ai_note;
ALTER TABLE dream_members RENAME COLUMN review_attempts TO ai_attempts;
ALTER TABLE dream_members RENAME COLUMN review_due TO ai_due;
ALTER TABLE dream_members RENAME COLUMN reviewed_at TO ai_reviewed_at;

-- A comparison's axis and subject are read by query. The idea repeated the card's source, and the
-- models and seed its jobs hold.
ALTER TABLE dream_cards ADD COLUMN axis TEXT NOT NULL DEFAULT '';
ALTER TABLE dream_cards ADD COLUMN subject TEXT NOT NULL DEFAULT '';
UPDATE dream_cards SET axis = coalesce(inputs->>'axis', ''), subject = coalesce(inputs->>'subject', ''),
    inputs = json_remove(inputs, '$.idea', '$.axis', '$.subject', '$.models', '$.seed');

ALTER TABLE dream_projects ADD COLUMN local_taste INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dream_project_versions ADD COLUMN local_taste INTEGER NOT NULL DEFAULT 0;
UPDATE dream_projects SET local_taste = coalesce(options->>'localTaste', 0), options = json_remove(options, '$.localTaste');
UPDATE dream_project_versions SET local_taste = coalesce(options->>'localTaste', 0), options = json_remove(options, '$.localTaste');

-- Allowed sizes split by kind; the sizes the app offered for videos become video sizes.
CREATE TEMP TABLE video_sizes(size TEXT PRIMARY KEY);
INSERT INTO video_sizes VALUES ('848x480'), ('480x848'), ('480x480'), ('640x480'), ('480x640'),
    ('1280x720'), ('720x1280'), ('720x720'), ('960x720'), ('720x960'),
    ('1920x1088'), ('1088x1920'), ('1088x1088'), ('1440x1088'), ('1088x1440');
UPDATE dream_projects SET options = json_set(options, '$.constraints.resolutions', json_object(
    'image', json((SELECT json_group_array(value) FROM json_each(options, '$.constraints.resolutions') WHERE value NOT IN (SELECT size FROM video_sizes))),
    'video', json((SELECT json_group_array(value) FROM json_each(options, '$.constraints.resolutions') WHERE value IN (SELECT size FROM video_sizes)))))
WHERE json_type(options, '$.constraints.resolutions') = 'array';
UPDATE dream_project_versions SET options = json_set(options, '$.constraints.resolutions', json_object(
    'image', json((SELECT json_group_array(value) FROM json_each(options, '$.constraints.resolutions') WHERE value NOT IN (SELECT size FROM video_sizes))),
    'video', json((SELECT json_group_array(value) FROM json_each(options, '$.constraints.resolutions') WHERE value IN (SELECT size FROM video_sizes)))))
WHERE json_type(options, '$.constraints.resolutions') = 'array';
UPDATE dream_proposals SET body = json_set(body, '$.constraints.resolutions', json_object(
    'image', json((SELECT json_group_array(value) FROM json_each(body, '$.constraints.resolutions') WHERE value NOT IN (SELECT size FROM video_sizes))),
    'video', json((SELECT json_group_array(value) FROM json_each(body, '$.constraints.resolutions') WHERE value IN (SELECT size FROM video_sizes)))))
WHERE json_type(body, '$.constraints.resolutions') = 'array';
DROP TABLE video_sizes;
