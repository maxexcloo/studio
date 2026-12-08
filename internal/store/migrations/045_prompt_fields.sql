-- Recent keeps the prompt and the negative prompt apart, counts each one's runs, and treats a
-- prompt that differs only in case or surrounding space as the same one.
DROP TRIGGER prompt_history_job;
ALTER TABLE prompt_history RENAME TO old_prompt_history;
CREATE TABLE prompt_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    field TEXT NOT NULL,
    prompt TEXT NOT NULL,
    model TEXT NOT NULL,
    kind TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    uses INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX prompt_text ON prompt_history(account_id,field,lower(trim(prompt)));
INSERT OR IGNORE INTO prompt_history(id,account_id,field,prompt,model,kind,updated_at,pinned,uses)
    SELECT id,account_id,'prompt',trim(prompt),model,kind,updated_at,pinned,1 FROM old_prompt_history
    ORDER BY pinned DESC,updated_at DESC,id DESC;
DROP TABLE old_prompt_history;
CREATE INDEX prompt_recent ON prompt_history(account_id,field,pinned DESC,updated_at DESC,id DESC);
CREATE TRIGGER prompt_history_job AFTER INSERT ON jobs
WHEN new.staged_set=''
    AND coalesce((SELECT value->>'promptHistory' FROM account_preferences WHERE account_id=new.account_id),1)=1
BEGIN
    INSERT INTO prompt_history(account_id,field,prompt,model,kind,updated_at,uses)
    SELECT new.account_id,field,trim(text),new.model,new.kind,new.created_at,1 FROM (
        SELECT 'prompt' AS field,new.request->>'prompt' AS text WHERE json_type(new.request,'$.prompt')='text'
        UNION ALL
        SELECT 'negative',new.request->>'negative_prompt' WHERE json_type(new.request,'$.negative_prompt')='text'
    ) WHERE length(trim(text)) BETWEEN 1 AND 16384
    ON CONFLICT(account_id,field,lower(trim(prompt))) DO UPDATE SET prompt=excluded.prompt,model=excluded.model,
        kind=excluded.kind,updated_at=excluded.updated_at,uses=uses+1;
    DELETE FROM prompt_history WHERE id IN (
       SELECT id FROM prompt_history WHERE account_id=new.account_id AND pinned=0
       ORDER BY updated_at DESC,id DESC LIMIT -1 OFFSET 500);
END;
