-- Learning from Civitai and from Reddit are separate choices, both starting as the one they replace.
UPDATE dream_accounts SET settings=json_remove(json_set(settings,
    '$.learnCivitai',json(iif(settings->>'browsing','true','false')),
    '$.learnReddit',json(iif(settings->>'browsing','true','false'))),'$.browsing')
WHERE settings->>'browsing' IS NOT NULL;
