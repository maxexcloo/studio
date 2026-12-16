UPDATE dream_projects SET options=json_remove(options,'$.person');
UPDATE dream_project_versions SET options=json_remove(options,'$.person');
