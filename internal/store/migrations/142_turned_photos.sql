-- Imported JPEGs were recorded at the size before their camera's turn; Studio measures them again as it starts.
UPDATE media SET width = 0, height = 0
WHERE mime = 'image/jpeg' AND origin IN ('upload', 'import', 'civitai', 'reddit') AND deleted_at IS NULL;
