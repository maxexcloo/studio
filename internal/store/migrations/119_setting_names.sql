-- Settings that differ only by kind lead with what they set, so they sort together.
UPDATE studio_settings SET key = 'plugins.dream.daily-limit-images' WHERE key = 'plugins.dream.image-daily-limit';
UPDATE studio_settings SET key = 'plugins.dream.daily-limit-videos' WHERE key = 'plugins.dream.video-daily-limit';
