-- A model's family comes from its Radiance card, so Studio's core keeps only the cards it saw.
DELETE FROM model_capabilities WHERE card IS NULL;
ALTER TABLE model_capabilities DROP COLUMN family;
