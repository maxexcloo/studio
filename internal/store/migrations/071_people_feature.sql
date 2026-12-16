-- The Characters feature is People, as the Library calls them.
UPDATE account_groups SET features=json_remove(json_set(features,'$.people',json(features->'$.characters')),'$.characters')
WHERE json_type(features,'$.characters') IS NOT NULL;
