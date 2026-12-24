-- A record is Reviewed once an administrator marks it; what is there already starts Reviewed.
ALTER TABLE library_items ADD COLUMN reviewed_at INTEGER;
ALTER TABLE library_items ADD COLUMN reviewed_by INTEGER;
UPDATE library_items SET reviewed_at = CAST(unixepoch('subsec') * 1000 AS INTEGER) WHERE kind <> 'guide-bindings';
