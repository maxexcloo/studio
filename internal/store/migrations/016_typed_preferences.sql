UPDATE account_preferences SET value=CASE WHEN json_type(value,'$.promptHistory') IN ('true','false')
    THEN json_object('promptHistory',json(value->'$.promptHistory')) ELSE '{}' END;
