-- Studio no longer keeps a default edit model: the Edit menu's own choice, else one that suits the image.
UPDATE studio_settings SET value = json_remove(value, '$.editModel') WHERE key = 'work';
