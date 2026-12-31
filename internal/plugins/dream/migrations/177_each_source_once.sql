-- Dream makes new ideas and comparisons, and uses each picture or clip a person has once. Comparisons keeps
-- its share; From Your Gallery (mixExisting) goes, and what it and New Ideas had is all new ideas.
UPDATE dream_accounts SET settings=json_remove(settings,'$.mixNew','$.mixExisting') WHERE settings IS NOT NULL;
-- Cards written under the old rules and not yet begun: takes of a like, revisits, series, changes, comparisons
-- of clips, clips from one picture to another, and remakes and continuations nobody asked for. Those already made stay.
UPDATE dream_cards SET status='withdrawn' WHERE status='pending' AND (source IN ('love','revisit','series','change')
    OR kind='video' AND source='comparison'
    OR source='animate' AND EXISTS(SELECT 1 FROM json_each(inputs,'$.referenceRoles') WHERE value='end')
    OR source='remaster' AND NOT EXISTS(SELECT 1 FROM dream_accounts a WHERE a.account_id=dream_cards.account_id AND a.settings->>'$.draftFirst'=1)
    OR source='extend' AND coalesce((SELECT a.settings->>'$.targetLength' FROM dream_accounts a WHERE a.account_id=dream_cards.account_id),-1)=0);
