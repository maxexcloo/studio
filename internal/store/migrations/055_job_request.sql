-- A job's request is what Studio sends to Radiance. Its references, chosen trigger words, upscale,
-- prompt enhancement and fallback are Studio's own, and the settings its lists show are read from it once, at insert.
CREATE TABLE job_references (
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    media_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    role TEXT NOT NULL CHECK (role IN ('reference', 'start', 'end')),
    PRIMARY KEY (job_id, position)
) WITHOUT ROWID;
CREATE INDEX job_references_media ON job_references(media_id);
INSERT INTO job_references(job_id, position, media_id, role)
SELECT id, position, (SELECT m.id FROM media m WHERE m.id = ref), CASE WHEN role IN ('reference', 'start', 'end') THEN role
    WHEN kind = 'video' THEN 'start' ELSE 'reference' END
FROM (SELECT j.id, j.kind, r.key AS position, CASE r.type WHEN 'object' THEN r.value ->> 'id' ELSE r.value END AS ref,
    coalesce(nullif(j.request ->> ('$.referenceRoles[' || r.key || ']'), ''), CASE r.type WHEN 'object' THEN r.value ->> 'role' END) AS role
    FROM jobs j, json_each(j.request, '$.referenceIds') r WHERE json_type(j.request, '$.referenceIds') = 'array');

ALTER TABLE jobs ADD COLUMN fallback TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN lora_triggers TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(lora_triggers));
ALTER TABLE jobs ADD COLUMN upscale_after INTEGER NOT NULL DEFAULT 0 CHECK (upscale_after IN (0, 1));
ALTER TABLE jobs ADD COLUMN enhance TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN prompt TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN negative_prompt TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN size TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN aspect_ratio TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN seconds TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN seed INTEGER;
ALTER TABLE jobs ADD COLUMN steps INTEGER;
ALTER TABLE jobs ADD COLUMN count INTEGER;
ALTER TABLE jobs ADD COLUMN loras TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(loras));
UPDATE jobs SET
    fallback = coalesce(CASE WHEN json_type(request, '$.fallbackFrom.message') = 'text' THEN request ->> '$.fallbackFrom.message' END, ''),
    lora_triggers = CASE WHEN json_type(request, '$.loraTriggers') = 'object' THEN request -> '$.loraTriggers' ELSE '{}' END,
    upscale_after = coalesce(json_type(request, '$.upscaleAfter') = 'true', 0),
    enhance = CASE WHEN json_type(request, '$.enhance') = 'text' THEN request ->> '$.enhance' ELSE '' END,
    prompt = CASE WHEN json_type(request, '$.prompt') = 'text' THEN request ->> '$.prompt' ELSE '' END,
    negative_prompt = CASE WHEN json_type(request, '$.negative_prompt') = 'text' THEN request ->> '$.negative_prompt' ELSE '' END,
    size = CASE WHEN json_type(request, '$.size') = 'text' THEN request ->> '$.size' ELSE '' END,
    aspect_ratio = CASE WHEN json_type(request, '$.aspect_ratio') = 'text' THEN request ->> '$.aspect_ratio' ELSE '' END,
    seconds = CASE WHEN json_type(request, '$.seconds') IN ('text', 'integer', 'real') THEN request ->> '$.seconds' ELSE '' END,
    seed = CASE WHEN json_type(request, '$.seed') = 'integer' THEN request ->> '$.seed' END,
    steps = coalesce(CASE WHEN json_type(request, '$.num_inference_steps') = 'integer' THEN request ->> '$.num_inference_steps' END,
        CASE WHEN json_type(request, '$.steps') = 'integer' THEN request ->> '$.steps' END),
    count = CASE WHEN json_type(request, '$.n') = 'integer' THEN request ->> '$.n' END,
    loras = (SELECT json_group_array(value) FROM json_each(request, '$.loras') WHERE type = 'text'),
    request = json_remove(request, '$.enhance', '$.fallbackFrom', '$.loraTriggers', '$.referenceIds', '$.referenceRoles', '$.upscaleAfter');

DROP TRIGGER prompt_history_job;
CREATE TRIGGER prompt_history_job AFTER INSERT ON jobs
WHEN new.staged_set=''
    AND coalesce((SELECT value->>'promptHistory' FROM account_preferences WHERE account_id=new.account_id),1)=1
BEGIN
    INSERT INTO prompt_history(account_id,field,prompt,model,kind,updated_at,uses)
    SELECT new.account_id,field,trim(text),new.model,new.kind,new.created_at,1 FROM (
        SELECT 'prompt' AS field,new.prompt AS text
        UNION ALL
        SELECT 'negative',new.negative_prompt
    ) WHERE length(trim(text)) BETWEEN 1 AND 16384
    ON CONFLICT(account_id,field,lower(trim(prompt))) DO UPDATE SET prompt=excluded.prompt,model=excluded.model,
        kind=excluded.kind,updated_at=excluded.updated_at,uses=uses+1;
    DELETE FROM prompt_history WHERE id IN (
       SELECT id FROM prompt_history WHERE account_id=new.account_id AND pinned=0
       ORDER BY updated_at DESC,id DESC LIMIT -1 OFFSET 500);
END;
