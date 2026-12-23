-- Images, videos and audio each keep their own Recent: a prompt has a row for every kind it ran
-- as, with that kind's own pin and use count.
DROP TRIGGER prompt_history_job;
DROP INDEX prompt_text;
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
CREATE UNIQUE INDEX prompt_text ON prompt_history(account_id,field,kind,lower(trim(prompt)));
-- What each kind's runs used; the bare model is the newest run's, as max() picks its row.
CREATE TABLE prompt_runs AS
    SELECT account_id,'prompt' AS field,kind,lower(trim(prompt)) AS text,model,max(created_at) AS updated_at,count(*) AS uses
    FROM jobs WHERE kind IN ('image','video','audio') AND coalesce((SELECT staged FROM sets WHERE id = jobs.set_id), 0) = 0
    GROUP BY account_id,kind,lower(trim(prompt))
    UNION ALL
    SELECT account_id,'negative',kind,lower(trim(negative_prompt)),model,max(created_at),count(*)
    FROM jobs WHERE kind IN ('image','video','audio') AND coalesce((SELECT staged FROM sets WHERE id = jobs.set_id), 0) = 0
    GROUP BY account_id,kind,lower(trim(negative_prompt));
CREATE INDEX prompt_runs_text ON prompt_runs(account_id,field,text);
-- A prompt moves to every kind that ran it, keeping its pin in each.
INSERT INTO prompt_history(account_id,field,prompt,model,kind,updated_at,pinned,uses)
    SELECT o.account_id,o.field,o.prompt,r.model,r.kind,r.updated_at,o.pinned,r.uses
    FROM old_prompt_history o JOIN prompt_runs r
        ON r.account_id = o.account_id AND r.field = o.field AND r.text = lower(trim(o.prompt))
    ORDER BY r.updated_at,o.id;
-- One whose runs are gone, or that was pinned unsent, keeps its kind, else joins the images.
INSERT INTO prompt_history(account_id,field,prompt,model,kind,updated_at,pinned,uses)
    SELECT account_id,field,prompt,model,CASE WHEN kind IN ('video','audio') THEN kind ELSE 'image' END,updated_at,pinned,uses
    FROM old_prompt_history o WHERE NOT EXISTS (SELECT 1 FROM prompt_runs r
        WHERE r.account_id = o.account_id AND r.field = o.field AND r.text = lower(trim(o.prompt)))
    ORDER BY updated_at,id;
DROP TABLE prompt_runs;
DROP TABLE old_prompt_history;
CREATE INDEX prompt_recent ON prompt_history(account_id,field,kind,pinned DESC,updated_at DESC,id DESC);
-- Dream's staged work isn't the person's prompt, so it stays out of their history.
CREATE TRIGGER prompt_history_job AFTER INSERT ON jobs
WHEN coalesce((SELECT staged FROM sets WHERE id = new.set_id), 0) = 0
    AND coalesce((SELECT value->>'promptHistory' FROM account_preferences WHERE account_id=new.account_id),1)=1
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
