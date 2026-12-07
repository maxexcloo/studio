-- Deleting an item looks up every row that references it, so each reference has an index.
CREATE INDEX jobs_parent ON jobs(parent_id);
CREATE INDEX media_parent_id ON media(parent_id);
CREATE INDEX media_upscale ON media(upscale_id);
CREATE INDEX media_ingests_media ON media_ingests(media_id);
CREATE INDEX gallery_collection_media_media ON gallery_collection_media(media_id);
CREATE INDEX reference_assets_media ON reference_assets(media_id);
-- Dream reads the most recently finished jobs.
CREATE INDEX jobs_updated ON jobs(updated_at);
