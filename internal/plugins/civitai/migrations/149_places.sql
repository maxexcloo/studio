-- What an account saved to come back to: creators, models and searches, each of which opens under
-- any kind of listing. They replace the creators followed and the saved pages, which held a kind, a
-- sort and a time too. A search's key is its words, tag and other narrowing as a query, A–Z.
CREATE TABLE civitai_places (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('creator', 'model', 'search')),
    key TEXT NOT NULL COLLATE NOCASE,
    name TEXT NOT NULL,
    saved_at INTEGER NOT NULL,
    PRIMARY KEY(account_id, kind, key)
);

INSERT INTO civitai_places SELECT account_id, 'creator', username, username, followed_at FROM civitai_follows;

-- A page of one creator or model alone becomes that place, and any other a search. One narrowed by
-- nothing but its sort and time is All, which is always there.
WITH pairs AS (
    SELECT p.account_id, p.id, j.key AS at,
        substr(j.value, 1, instr(j.value || '=', '=') - 1) AS field,
        substr(j.value, instr(j.value || '=', '=') + 1) AS value
    FROM civitai_pages p, json_each('[' || replace(json_quote(substr(p.path, instr(p.path || '?', '?') + 1)), '&', '","') || ']') j
    WHERE j.value <> ''
), kept AS (
    SELECT account_id, id, at, value,
        CASE WHEN field IN ('query', 'prompt') THEN 'q' ELSE field END AS field
    FROM pairs WHERE field NOT IN ('sort', 'period')
), pages AS (
    SELECT account_id, id, count(*) AS fields, min(field) AS field, min(value) AS value,
        -- As Go writes a query, so the same search saved again is the same one.
        replace(replace(replace(group_concat(field || '=' || value, '&' ORDER BY field, at), '*', '%2A'), '%7E', '~'), '%20', '+') AS key
    FROM kept GROUP BY account_id, id
), named AS (
    SELECT pages.*, p.updated_at,
        -- Its first part named the kind it listed.
        CASE WHEN p.name GLOB 'Models · ?*' OR p.name GLOB 'Images · ?*' OR p.name GLOB 'Videos · ?*' THEN substr(p.name, 10) ELSE p.name END AS name
    FROM pages JOIN civitai_pages p USING (account_id, id)
), places AS (
    SELECT *, CASE
        WHEN fields = 1 AND field = 'username' AND length(value) BETWEEN 1 AND 64 AND value NOT GLOB '*[^A-Za-z0-9_.-]*' THEN 'creator'
        WHEN fields = 1 AND field = 'modelId' THEN 'model'
        ELSE 'search' END AS kind
    FROM named
)
INSERT INTO civitai_places
SELECT account_id, kind,
    CASE kind WHEN 'search' THEN key ELSE value END,
    CASE kind WHEN 'search' THEN name WHEN 'creator' THEN value ELSE substr(name, 1, instr(name || ' · ', ' · ') - 1) END,
    updated_at
FROM places WHERE true ORDER BY updated_at
ON CONFLICT DO NOTHING;

DROP TABLE civitai_follows;
DROP TABLE civitai_pages;
