-- The capabilities each model's card showed while it was resident, since Radiance lists a cold
-- model without them, and the kind a plugin's model entry (Library's) names for a model never seen
-- resident.
CREATE TABLE model_capabilities (
    model TEXT PRIMARY KEY,
    card TEXT CHECK (json_valid(card)),
    fallback_kind TEXT
) WITHOUT ROWID;
