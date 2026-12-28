-- Make: Images and Make: Videos become a daily limit of 0, and Never Pause becomes Pause After Unseen at 0.
INSERT INTO dream_allocations(account_id,image_limit,video_limit)
    SELECT account_id,CASE WHEN settings->>'$.images'=0 THEN 0 END,CASE WHEN settings->>'$.videos'=0 THEN 0 END
    FROM dream_accounts WHERE settings->>'$.images'=0 OR settings->>'$.videos'=0
    ON CONFLICT(account_id) DO UPDATE SET image_limit=coalesce(excluded.image_limit,image_limit),video_limit=coalesce(excluded.video_limit,video_limit);
-- A saved 0 followed the administrator's limit until now, as leaving it out does.
UPDATE dream_accounts SET settings=json_remove(settings,'$.pauseAfterUnseenImages') WHERE settings->>'$.pauseAfterUnseenImages'=0;
UPDATE dream_accounts SET settings=json_remove(settings,'$.pauseAfterUnseenVideos') WHERE settings->>'$.pauseAfterUnseenVideos'=0;
UPDATE dream_accounts SET settings=json_set(settings,'$.pauseAfterUnseenImages',0,'$.pauseAfterUnseenVideos',0) WHERE settings->>'$.neverPause'=1;
UPDATE dream_accounts SET settings=json_remove(settings,'$.images','$.videos','$.neverPause');
