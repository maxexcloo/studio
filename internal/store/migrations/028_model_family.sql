-- The family a plugin's model entry (Library's) names, such as sdxl, which LoRAs are matched by.
ALTER TABLE model_capabilities ADD COLUMN family TEXT;
