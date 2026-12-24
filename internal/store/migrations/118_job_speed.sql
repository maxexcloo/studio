-- How a job shares Radiance's cards, chosen for its run: '' leaves it to radiance.gpu-use.
ALTER TABLE jobs ADD COLUMN speed TEXT NOT NULL DEFAULT '';
