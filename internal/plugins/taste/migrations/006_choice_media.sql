-- Deleting an item looks up the ratings that chose it.
CREATE INDEX taste_choices_media ON taste_choices(media_id);
