-- Projects keep to a shape rather than an exact ratio.
UPDATE dream_projects SET options = json_set(options, '$.constraints.aspects', json((
    SELECT json_group_array(shape) FROM (
        SELECT DISTINCT CASE
            WHEN value IN ('3:2', '4:3', '16:9') THEN 'landscape'
            WHEN value IN ('2:3', '3:4', '4:5', '9:16') THEN 'portrait'
            ELSE value END AS shape
        FROM json_each(options, '$.constraints.aspects')))))
WHERE json_type(options, '$.constraints.aspects') = 'array';
UPDATE dream_project_versions SET options = json_set(options, '$.constraints.aspects', json((
    SELECT json_group_array(shape) FROM (
        SELECT DISTINCT CASE
            WHEN value IN ('3:2', '4:3', '16:9') THEN 'landscape'
            WHEN value IN ('2:3', '3:4', '4:5', '9:16') THEN 'portrait'
            ELSE value END AS shape
        FROM json_each(options, '$.constraints.aspects')))))
WHERE json_type(options, '$.constraints.aspects') = 'array';
UPDATE dream_proposals SET body = json_set(body, '$.constraints.aspects', json((
    SELECT json_group_array(shape) FROM (
        SELECT DISTINCT CASE
            WHEN value IN ('3:2', '4:3', '16:9') THEN 'landscape'
            WHEN value IN ('2:3', '3:4', '4:5', '9:16') THEN 'portrait'
            ELSE value END AS shape
        FROM json_each(body, '$.constraints.aspects')))))
WHERE json_type(body, '$.constraints.aspects') = 'array';
