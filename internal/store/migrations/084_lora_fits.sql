-- What Radiance's /v1/loras/validate said of adapters on a model, kept across restarts. stamp is
-- Radiance's build and the model's card as it answered; an answer under another stamp is stale.
CREATE TABLE IF NOT EXISTS lora_fits (
  model TEXT NOT NULL,
  loras TEXT NOT NULL,
  stamp TEXT NOT NULL,
  fits INTEGER NOT NULL,
  PRIMARY KEY (model, loras)
);
