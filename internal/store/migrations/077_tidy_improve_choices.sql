-- Choices of the Improve templates that went: those that only reworded become Tidy, the rest
-- Enhance, and the previous app's uncensored pair Uncensored.
UPDATE account_preferences SET value = json_set(value, '$.enhance', CASE
    WHEN value->>'$.enhance' IN ('improve:concise', 'improve:structure') THEN 'improve:tidy'
    WHEN value->>'$.enhance' IN ('legacy:improve:nude', 'legacy:improve:uncensored') THEN 'improve:uncensored'
    ELSE 'improve:enhance' END)
WHERE value->>'$.enhance' IN ('improve:concise', 'improve:structure', 'improve:unexpected', 'improve:lettering',
    'improve:candid', 'legacy:improve:nude', 'legacy:improve:uncensored');
UPDATE jobs SET enhance = CASE
    WHEN enhance IN ('improve:concise', 'improve:structure') THEN 'improve:tidy'
    WHEN enhance IN ('legacy:improve:nude', 'legacy:improve:uncensored') THEN 'improve:uncensored'
    ELSE 'improve:enhance' END
WHERE status IN ('queued', 'failed') AND enhance IN ('improve:concise', 'improve:structure', 'improve:unexpected',
    'improve:lettering', 'improve:candid', 'legacy:improve:nude', 'legacy:improve:uncensored');
