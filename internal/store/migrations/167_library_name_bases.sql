-- The base model a LoRA's record is made for, which a list without a model beside it adds to a name
-- several LoRAs share; empty for models. The Library fills it as it rebuilds the names.
ALTER TABLE library_names ADD COLUMN base TEXT NOT NULL DEFAULT '';
