UPDATE dream_members SET previous_verdict = CASE previous_verdict WHEN 'like' THEN 'star' WHEN 'dislike' THEN 'hide' ELSE previous_verdict END;
