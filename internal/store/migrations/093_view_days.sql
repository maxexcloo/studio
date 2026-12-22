-- A saved view's date range is its length in days, not the moment it started when saved.
UPDATE gallery_views SET filters = json_remove(json_set(filters, '$.days',
    CASE WHEN unixepoch() * 1000 - (filters ->> '$.from') <= 129600000 THEN 1
         WHEN unixepoch() * 1000 - (filters ->> '$.from') <= 691200000 THEN 7
         WHEN unixepoch() * 1000 - (filters ->> '$.from') <= 2678400000 THEN 30
         ELSE 365 END), '$.from')
WHERE filters ->> '$.from' IS NOT NULL;
