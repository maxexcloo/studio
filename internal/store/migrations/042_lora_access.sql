-- Groups alone decide LoRA access, so no account keeps its own opt-out.
UPDATE accounts SET feature_off = json_remove(feature_off, '$.loras') WHERE json_type(feature_off, '$.loras') IS NOT NULL;
