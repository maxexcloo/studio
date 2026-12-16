-- Every spelling a media item may hold of a model or LoRA (its id, former ids, file names, pool
-- members) with the record it names and that record's name; the Library rebuilds it.
CREATE TABLE library_names (
    kind TEXT NOT NULL CHECK (kind IN ('model','lora')),
    alias TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (kind, alias)
) WITHOUT ROWID;
