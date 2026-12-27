-- Recent Prompts is off by default and turned off for existing accounts; turning it back on records prompts again.
UPDATE account_preferences
SET value = json_remove(value, '$.promptHistory')
WHERE json_type(value, '$.promptHistory') IS NOT NULL;

DROP TRIGGER prompt_history_job;
CREATE TRIGGER prompt_history_job AFTER INSERT ON jobs
WHEN coalesce((SELECT staged FROM sets WHERE id = new.set_id), 0) = 0
    AND coalesce((SELECT value->>'promptHistory' FROM account_preferences WHERE account_id=new.account_id),0)=1
BEGIN
    INSERT INTO prompt_history(account_id,field,prompt,model,kind,updated_at,uses)
    SELECT new.account_id,field,trim(text),new.model,new.kind,new.created_at,1 FROM (
        SELECT 'prompt' AS field,new.prompt AS text
        UNION ALL
        SELECT 'negative',new.negative_prompt
    ) WHERE length(trim(text)) BETWEEN 1 AND 16384
    ON CONFLICT(account_id,field,kind,lower(trim(prompt))) DO UPDATE SET prompt=excluded.prompt,model=excluded.model,
        updated_at=excluded.updated_at,uses=uses+1;
    DELETE FROM prompt_history WHERE id IN (
       SELECT id FROM prompt_history WHERE account_id=new.account_id AND pinned=0
       ORDER BY updated_at DESC,id DESC LIMIT -1 OFFSET 500);
END;
