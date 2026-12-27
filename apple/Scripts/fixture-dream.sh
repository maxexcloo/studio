#!/bin/sh
# Deals a fresh Dream deck, projects, suggestions and a Taste profile from the pictures fixture.sh made, for trying the
# app and its UI tests. Give it the same STUDIO_FIXTURE; the app rereads once it is opened again.
set -eu
sqlite3 -cmd '.timeout 5000' "${STUDIO_FIXTURE:-/tmp/studio-app}/data/studio.sqlite" <<'SQL'
PRAGMA foreign_keys=ON;
BEGIN IMMEDIATE;
DELETE FROM dream_cards; DELETE FROM dream_projects; DELETE FROM dream_mornings; DELETE FROM dream_proposals;
DELETE FROM taste_suggestions; DELETE FROM taste_notes; DELETE FROM taste_asks; DELETE FROM taste_profiles;
DELETE FROM taste_dismissed;
UPDATE media SET hidden=0, viewed_at=NULL, verdict='neutral', parent_id=NULL;
CREATE TEMP TABLE now AS SELECT unixepoch() * 1000 AS at;
-- A minute apart, so no two cards read the same.
UPDATE media SET created_at=(SELECT at FROM now)-86400000+id*60000;
CREATE TEMP TABLE pictures AS SELECT job_id, id, title, prompt, row_number() OVER (ORDER BY id) AS n FROM media
  WHERE kind='image' AND job_id IS NOT NULL AND deleted_at IS NULL;

INSERT INTO dream_projects(id,account_id,name,description,styles,avoid,enabled,favoured,options) VALUES
  (1,1,'Coastal Light','Quiet harbours and coastlines in soft light.','soft haze, muted film tones','people, text',1,1,
   '{"constraints":{"aspects":["landscape"],"models":["fixture-image"],"ranges":{"steps":{"min":10,"max":24}},"resolutions":{"image":["1248x832"]}}}'),
  (2,1,'High Country','Snow, ridgelines and weather above the treeline.','','',1,0,'{"constraints":{}}'),
  (3,1,'Still Life','Everyday objects on timber.','window light','clutter',0,0,'{"constraints":{"noLoras":true}}');
INSERT INTO dream_project_versions(project_id,version,name,description,styles,avoid,enabled,options,changed_by,why,changed_at)
  SELECT 1,0,'Coastal Light','Harbours in bright light.','soft haze','people',1,'{"constraints":{}}','dream','You liked the softer ones.',at-7200000 FROM now;
INSERT INTO dream_project_sources(account_id,project_id,kind,site,title,media,note,created_at)
  SELECT 1,1,'image','gallery',title,json_array(id),'Added by you',at FROM pictures,now WHERE n IN (1,5);

-- Single cards, one waiting for each source, a project's among them.
INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at,source,project_id,inputs)
  SELECT 1000+n,1,'single','image','ready',prompt,
    CASE n%4 WHEN 0 THEN 'You keep liking quiet scenes near water, so this tries one in lower light.'
      WHEN 1 THEN 'New ground: nothing like it is in your gallery yet.' WHEN 2 THEN 'Made for Coastal Light.' ELSE 'A follow-up to something you liked.' END,
    at-n*60000, CASE n%4 WHEN 0 THEN 'taste' WHEN 1 THEN 'explore' WHEN 2 THEN 'project' ELSE 'love' END, iif(n%4=2,1+(n%3)/2,NULL),
    '{"likes":["Quiet water","Low sun"],"styles":"muted film tones"}' FROM pictures,now WHERE n<=40;
INSERT INTO dream_jobs(card_id,job_id) SELECT 1000+n,job_id FROM pictures WHERE n<=40;

-- Two comparisons and a series.
INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at,source,question,axis,members,inputs)
  SELECT 2001,1,'pair','image','ready','Two boats','Finds out which model you prefer for boats.',at+1000,'comparison','Which guidance?','cfg',2,
    '{"sides":[{"label":"Guidance 5"},{"label":"Guidance 7"}]}' FROM now;
INSERT INTO dream_jobs(card_id,job_id,label) SELECT 2001,job_id,iif(n=41,'Guidance 5','Guidance 7') FROM pictures WHERE n IN (41,42);
INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at,source,members)
  SELECT 2002,1,'set','image','ready','Three moods','A short series from a picture you liked.',at+500,'series',3 FROM now;
INSERT INTO dream_jobs(card_id,job_id,label) SELECT 2002,job_id,'Mood '||(n-42) FROM pictures WHERE n IN (43,44,45);
-- An edit, whose original shows beside it.
UPDATE media SET parent_id=(SELECT id FROM pictures WHERE n=47), action='edit' WHERE id=(SELECT id FROM pictures WHERE n=46);
INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at,source,source_id)
  SELECT 2003,1,'single','image','ready',prompt,'Changes a picture you liked.',at+2000,'change',(SELECT id FROM pictures WHERE n=47) FROM pictures,now WHERE n=46;
INSERT INTO dream_jobs(card_id,job_id) SELECT 2003,job_id FROM pictures WHERE n=46;

-- Videos.
INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at,source)
  SELECT 3000+id,1,'single','video','ready',prompt,'Animates a picture you liked.',at-id,'animate' FROM media,now WHERE kind='video' AND job_id IS NOT NULL;
INSERT INTO dream_jobs(card_id,job_id) SELECT 3000+id,job_id FROM media WHERE kind='video' AND job_id IS NOT NULL;

-- Discards, one set aside by Dream itself.
INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at,decided_at,verdict,pass_reason,decided_by,source)
  SELECT 4000+n,1,'single','image','decided',prompt,'New ground.',at-n*60000,at-n*1000,'pass',CASE n%3 WHEN 0 THEN 'glitch' WHEN 1 THEN 'similar' ELSE '' END,
    iif(n%3=0,'dream','you'),'explore' FROM pictures,now WHERE n BETWEEN 48 AND 60;
INSERT INTO dream_jobs(card_id,job_id) SELECT 4000+n,job_id FROM pictures WHERE n BETWEEN 48 AND 60;
UPDATE media SET hidden=1 WHERE id IN (SELECT id FROM pictures WHERE n BETWEEN 48 AND 60);
INSERT INTO dream_members(card_id,media_id,choice,ai_score,ai_note) SELECT 4000+n,id,'pass',4,'' FROM pictures WHERE n BETWEEN 48 AND 60;
INSERT INTO dream_members(card_id,media_id,ai_score,ai_note) SELECT 1000+n,id,6+n%4,'Follows the brief closely.' FROM pictures WHERE n<=40;

INSERT INTO dream_mornings SELECT 1,at+86400000,json_object('cards',(SELECT json_group_array(1000+n) FROM pictures WHERE n BETWEEN 20 AND 27),
  'learnt',json('[{"kind":"tag","name":"harbour","liked":5,"decided":6},{"kind":"model","name":"fixture-image","liked":0,"decided":0}]'),
  'unliked',json('[{"model":"fixture-video","results":6,"tookMs":2520000}]')) FROM now;

INSERT INTO dream_proposals(account_id,project_id,kind,key,title,why,evidence,created_at,body,examples,scope,proposed_by)
  SELECT 1,1,'brief','a','Softer Light for Coastal Light','You liked 6 of 7 with haze and passed most in full sun.',
    (SELECT json_group_array(id) FROM pictures WHERE n<=6),at-3600000,
    '{"name":"Coastal Light","brief":{"description":"Quiet harbours and empty beaches in soft morning light.","styles":"soft haze, muted film tones","avoid":"people, text, hard sun"},"constraints":{"aspects":["landscape"],"models":["fixture-image"]},"enabled":true,"favoured":true,"version":1}','[]','','dream' FROM now
  UNION ALL SELECT 1,NULL,'project','b','Night Trains','You made 9 pictures of trains this week.','[]',at-7200000,
    '{"name":"Night Trains","brief":{"description":"Regional trains and platforms after dark.","styles":"tungsten light"},"constraints":{},"enabled":true}',
    '["A platform in light rain","A lit carriage crossing a viaduct"]','Trains and stations, at night.','dream' FROM now;

INSERT INTO taste_profiles VALUES (1,'{"likes":{"text":"Soft natural light, coastlines","refs":[{"kind":"words","id":"film grain","always":true},{"kind":"shapes","id":"landscape"},{"kind":"models","id":"fixture-image"}]},"dislikes":{"text":"Text in images","refs":[{"kind":"words","id":"neon","never":true},{"kind":"traits","id":"slow"}]},"areas":["dream","suggestions"],"cast":["A retired lighthouse keeper in a navy jumper"]}');
INSERT INTO taste_notes(account_id,text,created_at) SELECT 1,'Prefers wide scenes with a small subject.',at FROM now;
INSERT INTO taste_asks(account_id,kind,key,phrase,source,weight,created_at)
  SELECT 1,k,p,p,'job:'||p||s,3,at FROM now,(SELECT 'want' k,'morning mist' p UNION ALL SELECT 'avoid','watermarks'),(SELECT 1 s UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4);
INSERT INTO taste_suggestions(account_id,kind,key,title,why,change,evidence,preview,created_at)
  SELECT 1,'never','a','Never Use Lens Flare','You disliked 5 pictures with it.','{"likes":{},"dislikes":{"add":[{"kind":"words","id":"lens flare","never":true}],"remove":[{"kind":"traits","id":"slow"}]}}',5,12,at FROM now;
COMMIT;
SQL
echo Dealt
