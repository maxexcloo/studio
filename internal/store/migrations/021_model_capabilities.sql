-- The capabilities each model's card showed while it was resident: Radiance lists a cold model
-- without them.
CREATE TABLE model_capabilities (
    model TEXT PRIMARY KEY,
    card TEXT CHECK (json_valid(card))
) WITHOUT ROWID;
