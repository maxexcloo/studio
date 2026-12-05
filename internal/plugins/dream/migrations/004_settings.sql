-- Where Work Runs replaced each account's Dream providers and video length.
UPDATE dream_accounts SET settings=json_remove(settings,'$.imageProvider','$.videoProvider','$.videoSeconds');
