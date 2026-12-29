-- Studio's models become one setting for each role (models.*), and an account's own the few a person
-- picks. What each account's work ran on carries over; the uncensored choices beside the standard ones
-- become Prefer Uncensored and, once Library starts, each model's Uncensored Version.
CREATE TABLE role_accounts (id INTEGER PRIMARY KEY, uncensored INTEGER NOT NULL, own TEXT NOT NULL);
INSERT INTO role_accounts
SELECT a.id, (a.role = 'administrator' OR coalesce(g.features ->> '$.uncensoredModels', 0) = 1) AND coalesce(a.feature_off ->> '$.uncensoredModels', 0) = 0,
    coalesce(p.value, '{}')
FROM accounts a LEFT JOIN account_groups g ON g.id = a.group_id LEFT JOIN account_preferences p ON p.account_id = a.id
WHERE a.deleted = 0;

CREATE TABLE role_work (work TEXT NOT NULL);
INSERT INTO role_work SELECT coalesce((SELECT value FROM studio_settings WHERE key = 'work'), '{}');

-- Each role's old choices: Studio's standard and uncensored ones. Where Studio chose nothing for Fast or
-- Quality, a sole administrator's own choice was the one in use, so it becomes Studio's.
CREATE TABLE role_slots (key TEXT PRIMARY KEY, field TEXT NOT NULL, standard TEXT NOT NULL, uncensored TEXT NOT NULL);
INSERT INTO role_slots
SELECT r.column1, r.column2,
    coalesce(nullif(w.work ->> ('$.' || r.column2), ''), nullif(sole.own ->> ('$.' || r.column2), ''), ''),
    coalesce(nullif(w.work ->> ('$.' || r.column2 || 'Uncensored'), ''), iif(sole.uncensored, nullif(sole.own ->> ('$.' || r.column2 || 'Uncensored'), ''), NULL), '')
FROM (VALUES ('models.image-fast', 'imageModelFast'), ('models.image-quality', 'imageModelQuality'),
    ('models.video-fast', 'videoModelFast'), ('models.video-quality', 'videoModelQuality')) r
CROSS JOIN role_work w
LEFT JOIN (SELECT uncensored, own FROM role_accounts WHERE (SELECT count(*) FROM accounts WHERE role = 'administrator' AND deleted = 0 AND disabled = 0) = 1
    AND id = (SELECT id FROM accounts WHERE role = 'administrator' AND deleted = 0 AND disabled = 0)) sole ON 1;
INSERT INTO role_slots
SELECT 'models.text', 'textModel',
    coalesce(nullif(w.work ->> '$.textModel', ''), (SELECT value ->> '$' FROM studio_settings WHERE key = 'assistant.model'), ''),
    coalesce(w.work ->> '$.textModelUncensored', '')
FROM role_work w;

-- Dream wrote with its writer model only where no local text model was set, and background work with the
-- assistant's where new chats started on another.
INSERT OR IGNORE INTO studio_settings(key, value)
SELECT 'models.background-text', json_quote(chosen) FROM (
    SELECT coalesce(nullif(away, ''), iif(coalesce(model, '') = '' OR model GLOB 'cloud/*', nullif(writer, ''), NULL),
        iif(coalesce(started, '') <> '' AND started <> model, nullif(model, ''), NULL)) AS chosen FROM (SELECT
        (SELECT work ->> '$.textModel' FROM role_work) AS started,
        (SELECT value ->> '$' FROM studio_settings WHERE key = 'assistant.model') AS model,
        (SELECT value ->> '$' FROM studio_settings WHERE key = 'assistant.away-model') AS away,
        (SELECT value ->> '$' FROM studio_settings WHERE key = 'plugins.dream.writer-model') AS writer))
WHERE chosen IS NOT NULL;
INSERT OR IGNORE INTO studio_settings(key, value)
SELECT key, json_quote(iif(standard <> '', standard, uncensored)) FROM role_slots WHERE standard || uncensored <> '';

-- Library links each standard model to the uncensored one that went before it as it next starts, then
-- drops this (library.TakeModels).
INSERT INTO studio_settings(key, value)
SELECT 'model-versions', json_group_array(json_object('kind', kind, 'model', standard, 'version', uncensored)) FROM (
    SELECT CASE field WHEN 'textModel' THEN 'chat' ELSE substr(field, 1, 5) END AS kind, standard, uncensored FROM role_slots
    UNION SELECT substr(r.column1, 1, 5), coalesce(w.work ->> ('$.' || r.column1), ''), coalesce(w.work ->> ('$.' || r.column1 || 'Uncensored'), '')
    FROM role_work w, (VALUES ('imageModel'), ('videoModel')) r)
WHERE standard NOT IN ('', 'fast', 'quality', uncensored) AND uncensored NOT IN ('', 'fast', 'quality')
    AND standard NOT LIKE 'preset:%' AND uncensored NOT LIKE 'preset:%'
HAVING count(*) > 0;

-- An account's image, edit, video and text models: its own uncensored one where it could use it, its
-- standard one, else what Studio's Image and Video Model, which are gone, came to for it.
CREATE TABLE role_own (id INTEGER NOT NULL, field TEXT NOT NULL, model TEXT NOT NULL, PRIMARY KEY (id, field));
INSERT INTO role_own
SELECT a.id, r.column1, coalesce(iif(a.uncensored, nullif(a.own ->> ('$.' || r.column1 || 'Uncensored'), ''), NULL), nullif(a.own ->> ('$.' || r.column1), ''),
    iif(r.column1 = 'textModel', NULL, coalesce(
        iif(a.uncensored AND coalesce(w.work ->> ('$.' || r.column1), '') = '', nullif(w.work ->> ('$.' || r.column1 || 'Uncensored'), ''), NULL),
        nullif(w.work ->> ('$.' || r.column1), ''))), '')
FROM role_accounts a, role_work w, (VALUES ('imageModel'), ('videoModel'), ('textModel')) r;

-- Where it is on a class whose model it had chosen itself, that model is its own, unless Studio's is the same.
UPDATE role_own SET model = coalesce((
    SELECT chosen FROM (
        SELECT coalesce(iif(a.uncensored, nullif(a.own ->> ('$.' || s.field || 'Uncensored'), ''), NULL), nullif(a.own ->> ('$.' || s.field), '')) AS chosen, s.standard, s.uncensored
        FROM role_accounts a JOIN role_slots s ON s.field = role_own.field || iif(role_own.model = 'quality', 'Quality', 'Fast')
        WHERE a.id = role_own.id)
    WHERE chosen NOT IN (standard, uncensored)), model)
WHERE field <> 'textModel' AND model IN ('', 'fast', 'quality');
UPDATE role_own SET model = '' WHERE model = 'fast';

-- An account that chose an uncensored model prefers them, as does one that took Studio's by choosing no
-- standard model itself. One with a standard model of its own keeps it.
INSERT INTO account_preferences(account_id, value)
SELECT a.id, json_set('{}', '$.preferUncensored', json('true')) FROM role_accounts a, role_work w
WHERE true AND (
    EXISTS (SELECT 1 FROM json_each(a.own) WHERE key LIKE '%Uncensored' AND key <> 'preferUncensored' AND value <> '')
    OR (EXISTS (SELECT 1 FROM json_each(w.work) WHERE key LIKE '%Uncensored' AND value <> '')
        AND NOT EXISTS (SELECT 1 FROM json_each(a.own) WHERE value <> '' AND key IN ('imageModel', 'imageModelFast', 'imageModelQuality',
            'videoModel', 'videoModelFast', 'videoModelQuality', 'textModel', 'editModel'))))
ON CONFLICT(account_id) DO UPDATE SET value = json_set(value, '$.preferUncensored', json('true'));

INSERT OR IGNORE INTO account_preferences(account_id, value) SELECT DISTINCT id, '{}' FROM role_own WHERE model <> '';
UPDATE account_preferences SET value = json_remove(value, '$.chatModel', '$.imageModelFast', '$.imageModelQuality', '$.videoModelFast', '$.videoModelQuality',
    '$.imageModelUncensored', '$.imageModelFastUncensored', '$.imageModelQualityUncensored', '$.textModelUncensored',
    '$.videoModelUncensored', '$.videoModelFastUncensored', '$.videoModelQualityUncensored');
UPDATE account_preferences SET value = json_patch(value, (SELECT json_group_object(o.field, nullif(o.model, '')) FROM role_own o WHERE o.id = account_id))
WHERE account_id IN (SELECT id FROM role_own);

UPDATE studio_settings SET value = json_object('imageCount', coalesce(value ->> '$.imageCount', 0), 'videoSeconds', coalesce(value ->> '$.videoSeconds', 0)),
    version = version + 1 WHERE key = 'work';
DELETE FROM studio_settings WHERE key IN ('assistant.model', 'assistant.away-model', 'plugins.dream.writer-model');
DROP TABLE role_own;
DROP TABLE role_slots;
DROP TABLE role_work;
DROP TABLE role_accounts;
