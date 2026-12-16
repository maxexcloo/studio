-- The Build chip's rewritten phrases and packs. A seeded record nobody changed (still version 1)
-- takes the new text, and one the rewrite drops goes; an edited or deleted one stays as it is.
DELETE FROM library_item_versions WHERE owner_id=0 AND kind IN ('phrases','packs') AND id IN (
	SELECT id FROM library_items i WHERE i.owner_id=0 AND i.kind=library_item_versions.kind AND i.version=1);
DELETE FROM library_items WHERE owner_id=0 AND kind IN ('phrases','packs') AND version=1;
INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version)
SELECT * FROM (VALUES
    -- Subject
    (0,'phrases','elderly-fisherman','Elderly Fisherman','','{"section":"subject","phrase":"a weathered old fisherman in a salt-stained wool sweater"}',0,1),
    (0,'phrases','young-dancer','Young Dancer','','{"section":"subject","phrase":"a young dancer in worn rehearsal clothes"}',0,1),
    (0,'phrases','red-fox','Red Fox','','{"section":"subject","phrase":"a red fox with frost on its fur"}',0,1),
    (0,'phrases','perfume-bottle','Perfume Bottle','','{"section":"subject","phrase":"a faceted glass perfume bottle with amber liquid"}',0,1),
    (0,'phrases','lighthouse','Lighthouse','','{"section":"subject","phrase":"a lone striped lighthouse on a rocky point"}',0,1),
    (0,'phrases','street-vendor','Street Vendor','','{"section":"subject","phrase":"a street food vendor working a smoking grill"}',0,1),
    (0,'phrases','vintage-motorcycle','Vintage Motorcycle','','{"section":"subject","phrase":"a vintage motorcycle with chipped paint and chrome"}',0,1),
    (0,'phrases','mountain-cabin','Mountain Cabin','','{"section":"subject","phrase":"a small timber cabin with a lit window"}',0,1),
    (0,'phrases','astronaut','Astronaut','','{"section":"subject","phrase":"an astronaut in a scuffed white suit"}',0,1),
    (0,'phrases','chef','Chef','','{"section":"subject","phrase":"a chef plating a dish with tweezers"}',0,1),
    -- Action
    (0,'phrases','over-the-shoulder','Over the Shoulder','','{"section":"action","phrase":"glancing back over one shoulder"}',0,1),
    (0,'phrases','toward-the-camera','Toward the Camera','','{"section":"action","phrase":"striding toward the camera"}',0,1),
    (0,'phrases','laughing','Laughing','','{"section":"action","phrase":"caught mid-laugh, eyes creased"}',0,1),
    (0,'phrases','cross-legged','Cross-Legged','','{"section":"action","phrase":"sitting cross-legged on the floor"}',0,1),
    (0,'phrases','reaching-out','Reaching Out','','{"section":"action","phrase":"reaching out toward something just out of frame"}',0,1),
    (0,'phrases','lost-in-thought','Lost in Thought','','{"section":"action","phrase":"staring into the distance, lost in thought"}',0,1),
    (0,'phrases','mid-jump','Mid-Jump','','{"section":"action","phrase":"caught mid-jump, feet off the ground"}',0,1),
    (0,'phrases','reading','Reading','','{"section":"action","phrase":"absorbed in a paperback book"}',0,1),
    (0,'phrases','running-in-rain','Running in Rain','','{"section":"action","phrase":"running through the rain holding a jacket overhead"}',0,1),
    -- Setting
    (0,'phrases','rainy-street','Rainy Street','','{"section":"setting","phrase":"on a rain-soaked city street with puddle reflections"}',0,1),
    (0,'phrases','meadow','Meadow','','{"section":"setting","phrase":"in a wildflower meadow"}',0,1),
    (0,'phrases','workshop','Workshop','','{"section":"setting","phrase":"in a cluttered woodworking shop with sawdust in the air"}',0,1),
    (0,'phrases','foggy-harbor','Foggy Harbor','','{"section":"setting","phrase":"on a foggy harbor dock with moored boats"}',0,1),
    (0,'phrases','neon-alley','Neon Alley','','{"section":"setting","phrase":"in a narrow alley lit by neon signs"}',0,1),
    (0,'phrases','set-on-seamless','Seamless Backdrop','','{"section":"setting","phrase":"against a seamless paper backdrop"}',0,1),
    (0,'phrases','desert-at-dusk','Desert at Dusk','','{"section":"setting","phrase":"in an open desert at dusk"}',0,1),
    (0,'phrases','quiet-library','Quiet Library','','{"section":"setting","phrase":"between tall shelves in an old library"}',0,1),
    (0,'phrases','night-diner','Night Diner','','{"section":"setting","phrase":"in a late-night diner booth"}',0,1),
    (0,'phrases','subway-platform','Subway Platform','','{"section":"setting","phrase":"on a tiled subway platform as a train arrives"}',0,1),
    -- Style
    (0,'phrases','editorial','Editorial','','{"section":"style","phrase":"fashion editorial photograph"}',0,1),
    (0,'phrases','35mm-film','35mm Film','','{"section":"style","phrase":"35mm film photograph with natural grain"}',0,1),
    (0,'phrases','watercolor','Watercolor','','{"section":"style","phrase":"loose watercolor illustration on textured paper"}',0,1),
    (0,'phrases','cinematic','Cinematic','','{"section":"style","phrase":"cinematic film still"}',0,1),
    (0,'phrases','product-shot','Product Shot','','{"section":"style","phrase":"clean commercial product photograph"}',0,1),
    (0,'phrases','anime','Anime','','{"section":"style","phrase":"anime key visual with crisp line art"}',0,1),
    (0,'phrases','oil-painting','Oil Painting','','{"section":"style","phrase":"oil painting with visible brushstrokes"}',0,1),
    (0,'phrases','documentary','Documentary','','{"section":"style","phrase":"documentary photograph"}',0,1),
    (0,'phrases','ink-drawing','Ink Drawing','','{"section":"style","phrase":"pen and ink drawing with crosshatching"}',0,1),
    (0,'phrases','polaroid','Instant Photo','','{"section":"style","phrase":"faded instant photo with a white border"}',0,1),
    -- Light
    (0,'phrases','golden-hour','Golden Hour','','{"section":"light","phrase":"low golden hour sun"}',0,1),
    (0,'phrases','window-light','Window Light','','{"section":"light","phrase":"soft light from a side window"}',0,1),
    (0,'phrases','noon-sun','Noon Sun','','{"section":"light","phrase":"hard midday sun with short shadows"}',0,1),
    (0,'phrases','neon-glow','Neon Glow','','{"section":"light","phrase":"pink and blue neon glow"}',0,1),
    (0,'phrases','overcast','Overcast','','{"section":"light","phrase":"soft overcast light"}',0,1),
    (0,'phrases','rim-light','Rim Light','','{"section":"light","phrase":"strong rim light from behind"}',0,1),
    (0,'phrases','candlelight','Candlelight','','{"section":"light","phrase":"warm flickering candlelight"}',0,1),
    (0,'phrases','chiaroscuro','Chiaroscuro','','{"section":"light","phrase":"chiaroscuro light from a single source"}',0,1),
    (0,'phrases','blue-hour','Blue Hour','','{"section":"light","phrase":"cool blue hour twilight"}',0,1),
    (0,'phrases','camera-flash','Camera Flash','','{"section":"light","phrase":"direct on-camera flash"}',0,1),
    -- Camera
    (0,'phrases','close-up','Close-Up','','{"section":"camera","phrase":"tight close-up"}',0,1),
    (0,'phrases','wide-shot','Wide Shot','','{"section":"camera","phrase":"wide establishing shot"}',0,1),
    (0,'phrases','low-angle','Low Angle','','{"section":"camera","phrase":"low angle looking up"}',0,1),
    (0,'phrases','flat-lay','Flat Lay','','{"section":"camera","phrase":"overhead flat lay"}',0,1),
    (0,'phrases','shallow-focus','Shallow Focus','','{"section":"camera","phrase":"85mm lens, shallow depth of field"}',0,1),
    (0,'phrases','macro','Macro','','{"section":"camera","phrase":"macro shot of fine detail"}',0,1),
    (0,'phrases','dutch-angle','Dutch Angle','','{"section":"camera","phrase":"tilted dutch angle"}',0,1),
    (0,'phrases','through-foreground','Through Foreground','','{"section":"camera","phrase":"shot through out-of-focus foreground leaves"}',0,1),
    (0,'phrases','birds-eye','Bird''s-Eye View','','{"section":"camera","phrase":"bird''s-eye view from directly above"}',0,1),
    (0,'packs','film-noir','Film Noir','Neon alley and hard shadows','{"phrases":{"setting":"in a narrow alley lit by neon signs","style":"cinematic film still","light":"chiaroscuro light from a single source","camera":"low angle looking up"}}',0,1),
    (0,'packs','golden-portrait','Golden Portrait','Warm, soft-focus portrait','{"phrases":{"style":"fashion editorial photograph","light":"low golden hour sun","camera":"85mm lens, shallow depth of field"}}',0,1),
    (0,'packs','product-studio','Product Studio','Clean studio product look','{"phrases":{"setting":"against a seamless paper backdrop","style":"clean commercial product photograph","light":"strong rim light from behind","camera":"macro shot of fine detail"}}',0,1),
    (0,'packs','street-story','Street Story','Wet streets, documentary feel','{"phrases":{"setting":"on a rain-soaked city street with puddle reflections","style":"documentary photograph","light":"soft overcast light","camera":"wide establishing shot"}}',0,1),
    (0,'packs','storybook','Storybook','Gentle watercolor scene','{"phrases":{"setting":"in a wildflower meadow","style":"loose watercolor illustration on textured paper","light":"soft light from a side window","camera":"tight close-up"}}',0,1),
    (0,'packs','late-night','Late Night','Diner light after midnight','{"phrases":{"setting":"in a late-night diner booth","style":"35mm film photograph with natural grain","light":"pink and blue neon glow","camera":"tight close-up"}}',0,1),
    (0,'packs','party-snapshot','Party Snapshot','Flash-lit, candid and raw','{"phrases":{"style":"faded instant photo with a white border","light":"direct on-camera flash","camera":"tilted dutch angle"}}',0,1),
    (0,'packs','twilight-landscape','Twilight Landscape','Wide, cool and quiet','{"phrases":{"setting":"in an open desert at dusk","style":"cinematic film still","light":"cool blue hour twilight","camera":"wide establishing shot"}}',0,1)
) AS v WHERE NOT EXISTS (SELECT 1 FROM library_item_versions h WHERE h.owner_id=0 AND h.kind=v.column2 AND h.id=v.column3)
	AND NOT EXISTS (SELECT 1 FROM library_items i WHERE i.owner_id=0 AND i.kind=v.column2 AND i.id=v.column3);
