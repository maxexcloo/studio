-- Upscaling what is kept is now a choice to make: Automatic, the default until now, was saved along with
-- any other setting, so nobody is known to have picked it.
UPDATE dream_accounts SET settings=json_set(settings,'$.upscaleKept','off') WHERE settings->>'$.upscaleKept'='auto';
