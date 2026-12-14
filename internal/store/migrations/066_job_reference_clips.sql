-- A video job's references may be clips ('video') and sounds ('audio') as well as pictures.
CREATE TABLE job_references_new (
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    media_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    role TEXT NOT NULL CHECK (role IN ('reference', 'start', 'end', 'video', 'audio')),
    PRIMARY KEY (job_id, position)
) WITHOUT ROWID;
INSERT INTO job_references_new SELECT job_id, position, media_id, role FROM job_references;
DROP TABLE job_references;
ALTER TABLE job_references_new RENAME TO job_references;
CREATE INDEX job_references_media ON job_references(media_id);
