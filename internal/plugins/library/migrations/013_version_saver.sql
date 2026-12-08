-- The account that saved each version (save sets it); NULL for Studio's own saves and older ones.
ALTER TABLE library_item_versions ADD COLUMN saved_by INTEGER;

DROP TRIGGER library_record_insert;
CREATE TRIGGER library_record_insert AFTER INSERT ON library_items
BEGIN
    INSERT INTO library_item_versions(owner_id,kind,id,name,description,data,uncensored,version,saved_at) VALUES(
        new.owner_id,new.kind,new.id,new.name,new.description,new.data,new.uncensored,new.version,
        CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

DROP TRIGGER library_record_update;
CREATE TRIGGER library_record_update AFTER UPDATE OF version ON library_items
BEGIN
    INSERT INTO library_item_versions(owner_id,kind,id,name,description,data,uncensored,version,saved_at) VALUES(
        new.owner_id,new.kind,new.id,new.name,new.description,new.data,new.uncensored,new.version,
        CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
