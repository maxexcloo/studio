package library

// How each family of built-in templates ends, after the one direction a template names: landed, filmed,
// together and lively for a direction that is itself brisk, carried, timed and shared for any other.
const (
	landed   = `It is under way from the first frame, at brisk, real-time speed: show it start, hit, and land, each thing causing the next, with real weight and the sounds it makes, and end on a picture visibly different from the opening.`
	filmed   = `Time the move to that action, which is under way from the first frame at brisk, real-time speed and knocks, opens, scatters, or carries off something in the scene. The move never circles or drifts past people who only stand or watch, and the last frame shows what the action changed.`
	together = `Both are busy with their hands and bodies from the first frame, at brisk, real-time speed, and each line sets off something physical. Give them one or two short quoted lines about what is in front of them. With one person in the picture, an adult who belongs there comes in and joins them. With nobody, let its animals or objects play it out in what they do. End with something moved, taken, spilled, or swapped.`

	// The picture sets how big the rest play, from a held look to a leap.
	carried = `It is under way from the first frame, at real-time speed and at the picture's own energy, each thing leading to the next, and it ends on a picture visibly different from the opening, however small the change.`
	timed   = `Time the move to what is really happening, which is under way from the first frame at real-time speed and at the picture's own energy. The move never drifts past a scene where nothing happens, and the last frame shows what the action changed.`
	shared  = `Both take part from the first frame, at real-time speed and at the picture's own energy. Give them one or two short quoted lines about what is in front of them. With one person in the picture, an adult who belongs there comes in and joins them. With nobody, let its animals or objects play it out in what they do. End with something changed between or around them, however small.`

	relit      = `Say where the light sits and its color, which side of the face, which folds of clothing, and which surfaces it catches, and where the shadows fall. Use only that one light logic and make the change plain at a glance. ` + keepLit
	keepLit    = `Change nothing else: the face, hair, build, expression, pose, outfit, place, and framing stay exactly as they are.`
	redressed  = `Name each garment with its fabric, cut, and color, plus shoes and one accessory, fitted to the pose with real folds. Change nothing else: the face, hair, build, expression, pose, place, lighting, and framing stay exactly as they are.`
	resettled  = `Give the place its ground, its nearest wall or horizon, a few things that belong there, and its own light on the subject, who touches it by leaning, sitting, holding, or standing in it. Change nothing else: the face, hair, build, outfit, visual style, and shot size stay exactly as they are.`
	reposed    = `They are caught in the act, not posing: show where their weight is, what each hand does, and how hair and clothing follow. Change nothing else: the face, hair, build, outfit, place, lighting, and style stay exactly as they are.`
	reframed   = `State the shot size, the camera's height, how wide or long the lens feels, and what is sharp and what is soft. Change nothing else: the subject, outfit, action, place, and lighting stay exactly as they are.`
	remade     = `Commit to that one craft and let it simplify the detail the way the medium really would. Keep the subject, pose, composition, place, and action recognizable.`
	shot       = `Keep real skin and surface texture. Keep the subject's identity, pose, outfit, setting, and action, and add no borders, date stamps, or text.`
	unlettered = `Add no logos, buttons, captions, or made-up lettering.`
	titled     = `Leave a clean space for the title and add no lettering unless the person gives the words.`
	themselves = `Keep the subject's identity, face, and build.`
	lively     = `Something physical happens from the first frame to the last, at brisk, real-time speed, each thing causing the next, and it ends on a picture visibly different from the opening.`
	choose     = `Choose the one approach below that suits this picture best and carry it out alone; ignore the others.`
)

// systemTemplates are the built-in Improve Prompt, Animate and Edit & Recreate change templates, each
// taking one direction. Each is seeded as a Library record that can be edited and restored (seedTemplates).
var systemTemplates = []Template{
	// Improve Prompt
	{ID: "improve:tidy", Name: "Tidy", Description: "Cleans up wording, adds nothing.", Kind: "improve",
		Instruction: `Clean up spelling, grammar, and phrasing, and format the prompt for the model's guide. Merge loose notes and corrections into one coherent request, letting later notes override earlier ones and describing each subject once. Keep every subject, detail, style, and quoted text exactly as given, and add nothing new.`},
	{ID: "improve:enhance", Name: "Enhance", Description: "Makes what's there specific.", Kind: "improve",
		Instruction: `Keep the exact subject, setting, action, and style, and turn every vague word into something a camera would record: an adjective becomes the material, color, or wear it stands for, a mood becomes the posture, expression, and light that show it, and "nice light" becomes a named source with its direction. Say where the subject sits in the frame and what their hands and eyes are doing. Add only small details that already belong to this scene, never a new subject, a new place, or a twist, and write it as full and detailed as the model's guide asks.`},
	{ID: "improve:creative", Name: "Creative", Description: "Builds a scene around the idea.", Kind: "improve",
		Instruction: `Keep the requested subject, action, and any named style, and decide everything left open as a photographer on location would, in plain nouns rather than mood words. Set aside the first answer that comes to mind for this subject, and warm golden light with it, and take one that is just as true and less expected. Catch the subject in the middle of something, looking at what they are doing rather than at the camera unless the prompt asks otherwise. Where no place is given, set it somewhere this subject would actually spend an ordinary day and name three things found there. Light it from one named source that the place really has, and say what it falls on and what it leaves dark. Put the camera where a person could stand, and say how near, how high, and what is in front of the lens. Add one small thing that hints at what happened just before, and one honest imperfection that only this subject or place would have. Keep it one scene with one subject of attention, as full and detailed as the model's guide asks.`},
	{ID: "improve:fix", Name: "Fix Issues", Description: "Fixes counts, hands and text.", Kind: "improve", Modifier: true,
		Instruction: `Resolve ambiguities that image models mishandle: exact counts, which hand holds or touches what, left-and-right placement, clear spatial separation, and clean silhouettes. Quote any text meant to appear verbatim and state where and how it is rendered. Leave the subject, style, and mood unchanged.`},

	// Animate: top level
	{ID: "animate:best-fit", Name: "Best Fit", Description: "Follows the picture's own mood.", Kind: "animate", Dynamic: true, Open: true, Speech: SpeechAsked,
		Instruction: `Continue this picture the way it asks to be continued. First read what is really in it: who or what is there, what they are in the middle of, what is within reach, the light, and the mood, whether calm, playful, tender, sensual, dramatic, or cinematic. Then write the one continuation that feels inevitable for it, at that mood's own energy: a quiet picture gets quiet, absorbing movement, and a wild one goes all out. Never force a joke, an accident, a pursuit, or a stranger onto a picture that doesn't suggest one. Make it rich and specific: exactly how hands, weight, hair, fabric, and surroundings move, what each movement leads to, one camera move that suits the mood, and the sounds of the place. Where people are already together, a short line between them is welcome if it fits; otherwise nobody speaks. It is under way from the first frame, at real-time speed, and ends on a picture visibly different from the opening, however small the difference this mood allows.`,
		Video:       `The subject keeps doing what the picture caught them at and sees it through, in its own mood and at its own energy, with natural weight, hair and clothing moving with them and the surroundings alive around them; the camera moves with the action at real-time speed, with the natural sound of the place.`},
	{ID: "animate:surprise-me", Name: "Surprise Me", Description: "Somewhere you wouldn't expect.", Kind: "animate", Dynamic: true, Open: true, Fresh: true, Speech: SpeechAsked,
		Instruction: `Take this picture somewhere nobody would guess from looking at it, and make it feel right once seen. First read what is really in it: who or what is there, what they are in the middle of, what is within reach, the light, and the mood, whether calm, playful, tender, sensual, dramatic, or cinematic. Set aside the first ideas that come to mind, and any that would fit another picture just as well. Build one bold idea out of a detail only this picture has, and let it open up: the first beat sets it going, the next turns it, and the last shows its boldest result. It may be funny, strange, tender, thrilling, or grand, whichever this picture makes least expected and still earns. The people, the place, and the look stay recognizable. Make it rich and specific: exactly how hands, weight, hair, fabric, and surroundings move, what each movement leads to, one camera move that reveals the idea, and the sounds of the place. Let people speak only where a short line makes the surprise land. It is under way from the first frame, at real-time speed, and ends on a picture visibly different from the opening.`,
		Video:       `The subject puts the most distinctive thing in the picture to a use nobody would expect, at once and with real weight, and the surroundings answer it, each movement leading to the next until the scene looks boldly different; the camera moves to reveal it at real-time speed, with natural sound.`},

	// Animate: Action & Story
	{ID: "animate:pick-action", Name: "Pick for Me", Description: "What suits this picture best.", Kind: "animate", Group: GroupAction, Dynamic: true, Pick: true,
		Instruction: choose + ` ` + carried,
		Video:       `The subject sees through what the picture caught them at and something in the scene answers it, with real weight and a clear result that changes the picture, at real-time speed and the picture's own energy, with natural sound.`},
	{ID: "animate:chain-reaction", Name: "Chain Reaction", Description: "One accident sets off the next.", Kind: "animate", Group: GroupAction, Dynamic: true,
		Instruction: `One small accident in the scene sets off the next, each through a physical cause and bigger than the last, while whoever is there scrambles to stop it, until the last one lands. ` + landed,
		Video:       `Something small tips over in the scene at once and knocks the next thing, which sets off a third, while the subject lunges after them and the last one lands with a crash; the camera follows the chain at real-time speed with the sound of each impact.`},
	{ID: "animate:chase", Name: "Chase", Description: "After something getting away.", Kind: "animate", Group: GroupAction, Dynamic: true,
		Instruction: `Someone or something bolts, and they tear after it through the place, dodging, vaulting, or knocking aside what is in the way, until they grab it or it gets away. ` + landed,
		Video:       `Something bolts through the place and the subject runs after it at once, dodging and knocking aside what is in the way, and makes a grab for it; the camera tracks alongside at real-time speed with running footsteps.`},
	{ID: "animate:living", Name: "Come Alive", Description: "Finishes the action, then does more.", Kind: "animate", Group: GroupAction, Dynamic: true,
		Instruction: `They finish what the picture caught them doing, and its result leads them naturally into the next thing: they take up what is near, put it to use, or turn to whoever is there. Someone resting may go on resting while something changes in their hands or around them. ` + carried,
		Video:       `The subject finishes the action the picture caught them in and moves naturally on to the next thing within reach, leaving it visibly changed, at real-time speed and the picture's own energy, with clothing and hair moving with them and the sounds of the place.`},
	{ID: "animate:discovery", Name: "Discovery", Description: "They uncover something hidden.", Kind: "animate", Group: GroupAction, Dynamic: true,
		Instruction: `They uncover something hidden in the scene, and then do something with it: use it, open it, wear it, or hand it on. What they do with it shows what it is. ` + carried,
		Video:       `The subject moves aside what covers something hidden, brings it into the open, and puts it to use; the camera pushes in on their hands and follows it up, at real-time speed and the picture's own energy, with natural sound.`},
	{ID: "animate:lights-change", Name: "Lights Out", Description: "The lights fail and they scramble.", Kind: "animate", Group: GroupAction, Dynamic: true,
		Instruction: `The lights of the place blow, fail, or change at once, altering every color, and they scramble: feeling their way, knocking something over, and getting another light going or the first one back. ` + landed,
		Video:       `The lights of the place burst and go out, leaving one source, and the subject scrambles across to it, knocking something over, snatches it up, and swings it round to light the place anew; the camera moves with them at real-time speed with the sound of it all.`},
	{ID: "animate:mishap", Name: "Mishap", Description: "Saved at the last instant, or not.", Kind: "animate", Group: GroupAction, Dynamic: true,
		Instruction: `Something slips, tips, or spills, and they dive to save it, catching it at the last instant or making a bigger mess. ` + landed,
		Video:       `Something within reach slips and falls, and the subject lunges to catch it, knocks something else over, and grabs it just in time; the camera whips round to follow it, at real-time speed with natural sound.`},
	{ID: "animate:action", Name: "Run & Jump", Description: "A sprint, then a leap.", Kind: "animate", Group: GroupAction, Dynamic: true,
		Instruction: `They break into a sprint across the space, then leap over, onto, or off what is at the end of it, and the landing scatters, splashes, or topples something. ` + landed,
		Video:       `The subject breaks into a run at once and leaps with real weight and follow-through, splashing or scattering something on landing; the camera tracks alongside at real-time speed, with sounds of effort and impact.`},
	{ID: "animate:storm", Name: "Storm Hits", Description: "Weather breaks and they fight it.", Kind: "animate", Group: GroupAction, Dynamic: true,
		Instruction: `Weather breaks over the scene all at once, tearing loose whatever it can, and they fight it: chasing, tying down, dragging in, or holding on to things. Indoors, it bursts in through a door or window. ` + landed,
		Video:       `Wind and rain burst over the scene, whipping hair and clothing and tearing things loose, while the subject grabs what is blowing away and drags it to safety; the camera shakes with the gusts, at real-time speed with the sound of the storm.`},
	{ID: "animate:swing-throw", Name: "Swing & Throw", Description: "Hurls something that lands.", Kind: "animate", Group: GroupAction, Dynamic: true,
		Instruction: `They snatch up something within reach and hurl or swing it, putting their back into it, and it hits something that breaks, topples, splashes, or bounces back at them. ` + landed,
		Video:       `The subject snatches up something within reach, winds up, and hurls it, and it lands with force and knocks something over; the camera whips round to catch the landing at real-time speed, with the sound of impact.`},
	{ID: "animate:twist", Name: "Unexpected Visitor", Description: "Someone bursts in, making trouble.", Kind: "animate", Group: GroupAction, Dynamic: true,
		Instruction: `An animal or an adult who could be found here barges in and causes trouble, grabbing, spilling, or running off with something, and whoever is there has to chase, wrestle, or outwit them. ` + landed,
		Video:       `An animal bursts in from outside the frame, snatches something in the scene, and runs off with it while the subject scrambles after it; the camera swings round to catch it, at real-time speed with natural sound.`},

	// Animate: Camera
	{ID: "animate:pick-camera", Name: "Pick for Me", Description: "What suits this picture best.", Kind: "animate", Group: GroupCamera, Dynamic: true, Pick: true,
		Instruction: choose + ` ` + timed,
		Video:       `The camera moves through the space with the subject as they carry a purposeful action through and change something in the scene, at real-time speed and the picture's own energy, with the sounds of the action.`},
	{ID: "animate:arc", Name: "Arc Around", Description: "Circles as the moment peaks.", Kind: "animate", Group: GroupCamera, Dynamic: true,
		Instruction: `The camera arcs around them, the background sliding past behind, as what they are doing reaches its height. ` + timed,
		Video:       `The camera arcs around the subject as what they are doing reaches its height, the background sliding past behind them, at real-time speed and the picture's own energy, with the sounds of the action.`},
	{ID: "animate:crane", Name: "Crane Up", Description: "Rises as the action spreads.", Kind: "animate", Group: GroupCamera, Dynamic: true,
		Instruction: `The camera cranes up and pulls back as their action spreads through the place, each thing it touches bringing more of the place into view. ` + timed,
		Video:       `The camera cranes up and back from the subject as what they do spreads through the place and more and more of it comes into view, at real-time speed and the picture's own energy, with the sound of it all.`},
	{ID: "animate:crash-zoom", Name: "Crash Zoom", Description: "Snaps in on the impact.", Kind: "animate", Group: GroupCamera, Dynamic: true,
		Instruction: `Something crashes, bursts, or breaks loose, and the camera crash-zooms onto the hands or body that spring to deal with it, landing hard as they grab, dodge, or catch it. ` + filmed,
		Video:       `Something crashes down beside the subject and the camera crash-zooms onto their hands as they spring to grab it, at real-time speed with natural sound.`},
	{ID: "animate:dolly-zoom", Name: "Dolly Zoom", Description: "The background stretches away.", Kind: "animate", Group: GroupCamera, Dynamic: true,
		Instruction: `A dolly zoom: the subject stays the same size while the background stretches away behind them, as the ground, a prop, or a crowd gives way and they grab hold, brace, or bolt. ` + filmed,
		Video:       `A dolly zoom: the subject stays the same size while the background stretches away behind them, as something gives way beside them and they lunge and grab hold of it, at real-time speed, with the sound of it breaking loose.`},
	{ID: "animate:fpv-drone", Name: "FPV Drone", Description: "Swoops through to the action.", Kind: "animate", Group: GroupCamera, Dynamic: true,
		Instruction: `An FPV drone shot swoops fast through the space, banking past obstacles close to the lens, and chases them as they run, ride, climb, or jump, its rush blowing loose things about. ` + filmed,
		Video:       `An FPV drone shot swoops fast through the space, banking past obstacles, and chases the subject as they sprint and leap clear of something in the way, loose things blowing about behind them, at real-time speed with rushing air.`},
	{ID: "animate:push-in", Name: "Push In", Description: "Closes in on hands at work.", Kind: "animate", Group: GroupCamera, Dynamic: true,
		Instruction: `The camera pushes in from the opening framing until it is close on their hands, or on what matters most in the picture, arriving just as the action there changes something. ` + timed,
		Video:       `The camera pushes in until it is close on the subject's hands as they finish what they are doing and it changes something in the scene, at real-time speed and the picture's own energy, with the sounds of the action.`},
	{ID: "animate:their-eyes", Name: "Through Their Eyes", Description: "What they see and do.", Kind: "animate", Group: GroupCamera, Dynamic: true,
		Instruction: `The camera swings round into a point-of-view shot through their eyes as they go to what is in front of them, their hands reaching into the frame to use it. ` + timed,
		Video:       `The camera swings round into a point-of-view shot through the subject's eyes, moving forward as their hands reach into the frame, take up what is in front of them, and put it to use, at real-time speed and the picture's own energy, with natural sound.`},
	{ID: "animate:whip-pan", Name: "Whip Pan", Description: "Snaps across to a surprise.", Kind: "animate", Group: GroupCamera, Dynamic: true,
		Instruction: `The camera whip-pans from what they are doing to a surprise elsewhere in the place, already charging, falling, or spilling toward them, and they jump to meet it. ` + filmed,
		Video:       `The camera whip-pans from the subject at work to a surprise elsewhere in the place, which charges at them and sends them jumping clear, at real-time speed with natural sound.`},

	// Animate: People
	{ID: "animate:pick-people", Name: "Pick for Me", Description: "What suits this picture best.", Kind: "animate", Group: GroupPeople, Dynamic: true, Pick: true, Speech: SpeechTalk,
		Instruction: choose + ` ` + carried,
		Video:       `Two people in the scene share something in front of them, with a short line each, and what is said changes what they do with it, at real-time speed and the picture's own energy, with the sound of the room.`},
	{ID: "animate:argument", Name: "Argument", Description: "One of them gives way.", Kind: "animate", Group: GroupPeople, Dynamic: true, Speech: SpeechTalk,
		Instruction: `They fight over something in the scene, both with a hand on it, tugging, snatching, and pushing it back and forth, until one lets go or gives way and the other goes stumbling. ` + together,
		Video:       `Two people tug something in the scene back and forth, one short line each, until one lets go and the other stumbles back with it into something else, at real-time speed with the sound of the room.`},
	{ID: "animate:dialogue", Name: "Conversation", Description: "A short exchange that changes something.", Kind: "animate", Group: GroupPeople, Dynamic: true, Speech: SpeechTalk,
		Instruction: `They trade a short exchange about what is in front of them, as close or as lively as the picture suggests, and what is said changes what one of them does next. ` + shared,
		Video:       `Two people trade one short line each about what is in front of them, and the second line changes what one of them does next, at real-time speed and the picture's own energy, with the sound of the room.`},
	{ID: "animate:dare", Name: "Dare", Description: "One challenges, the other tries.", Kind: "animate", Group: GroupPeople, Dynamic: true, Speech: SpeechTalk,
		Instruction: `One challenges the other to do something daring with what is here, and the other goes for it at once with their whole body, and pulls it off or crashes out. ` + together,
		Video:       `One person dares the other with a short line and shoves something in the scene at them, and the other goes for it at once with their whole body and it ends in a splash, crash, or cheer, at real-time speed with the sound of the room.`},
	{ID: "animate:phone-call", Name: "Phone Call", Description: "News arrives and they act on it.", Kind: "animate", Group: GroupPeople, Dynamic: true, Speech: SpeechAsked,
		Instruction: `News arrives on a phone or radio in view, and they act on it: they answer with one or two short quoted lines, and what they do next shows what the news was. Whoever calls is never heard. With nobody in the picture, an adult who belongs there comes in to answer. ` + carried,
		Video:       `A phone rings in the scene, the subject answers with a short line, and what they do next shows what the news was, at real-time speed and the picture's own energy, with the sound of the room.`},
	{ID: "animate:secret", Name: "Secret", Description: "A whisper changes what comes next.", Kind: "animate", Group: GroupPeople, Dynamic: true, Speech: SpeechTalk,
		Instruction: `One draws the other close and whispers a few words, and what is whispered changes what they both do next. ` + shared,
		Video:       `One person draws the other close and whispers a short line, and what they both do next shows what it was, at real-time speed and the picture's own energy, with the sound of the room.`},
	{ID: "animate:tease", Name: "Tease", Description: "A trick, then getting even.", Kind: "animate", Group: GroupPeople, Dynamic: true, Speech: SpeechTalk,
		Instruction: `One plays a small trick on the other with something in the scene, and the other gets their own back in kind. ` + shared,
		Video:       `One person plays a small trick on the other with something in the scene, and the other laughs and gets their own back, at real-time speed and the picture's own energy, with the sound of the room.`},

	// Animate: Social & Creative
	{ID: "animate:pick-social", Name: "Pick for Me", Description: "What suits this picture best.", Kind: "animate", Group: GroupSocial, Dynamic: true, Pick: true, Speech: SpeechAsked,
		Instruction: choose + ` ` + carried,
		Video:       `The scene plays as a short, eye-catching clip made for a phone: the most striking thing in it comes into motion at once, leads to something more, and ends on a strong, changed last frame, at real-time speed and the picture's own energy, with crisp natural sound.`},
	{ID: "animate:dance-trend", Name: "Dance Trend", Description: "A sharp routine to a beat.", Kind: "animate", Group: GroupSocial, Dynamic: true, Speech: SpeechSilent,
		Instruction: `They burst straight into a short, sharp dance routine to the camera, with full-body moves, steps, spins, and drops that travel across the place and hit the beat of the music, using one thing in the scene as a prop, and land the last move with a jump or a slide. ` + lively,
		Video:       `The subject bursts into a short, sharp dance routine to the camera, full-body steps, spins, and drops that travel across the place, each move hitting the beat of the music, and lands the last one with a slide, at real-time speed.`},
	{ID: "animate:objects-alive", Name: "Objects Come Alive", Description: "With a mind of their own.", Kind: "animate", Group: GroupSocial, Dynamic: true,
		Instruction: `Objects in the scene come alive and race about with a mind of their own, each in the way its shape and weight suggest: hopping, rolling, climbing, and bumping into one another, and anyone there has to dodge or catch them. ` + lively,
		Video:       `Objects in the scene come alive and hop, roll, and climb about with a mind of their own, bumping into one another while the subject tries to catch them, at real-time speed with the sounds they make.`},
	{ID: "animate:satisfying", Name: "Oddly Satisfying", Description: "A slice, a pour, a perfect fit.", Kind: "animate", Group: GroupSocial, Dynamic: true, Speech: SpeechSilent,
		Instruction: `Close on crisp textures and sounds: sure hands or a tool work on one thing in the scene, one clean action after another, carried through to its neat end. ` + carried,
		Video:       `Close on one thing in the scene as sure hands work on it, one clean action after another until it is finished, with crisp textures and clear, close sounds, at real-time speed.`},
	{ID: "animate:outfit-reveal", Name: "Outfit Reveal", Description: "They come up and show it off.", Kind: "animate", Group: GroupSocial, Dynamic: true,
		Instruction: `They come toward the camera and show off to the camera the outfit they already have on, letting how they move bring out its shape, its fabric, and one detail of it. The outfit never changes. With nobody there, show off the main thing in the picture the same way. ` + carried,
		Video:       `The subject comes through the place toward the camera and shows off the outfit they have on, their movement bringing out its shape and fabric and one detail of it, at real-time speed and the picture's own energy, with footsteps and the sound of cloth.`},
	{ID: "animate:product-ad", Name: "Product Ad", Description: "One object is the star.", Kind: "animate", Group: GroupSocial, Dynamic: true, Speech: SpeechSilent,
		Instruction: `One object in the scene is the star of an ad: someone or something puts it to the use it is made for, with camera moves that follow the action and bring out its shape and surface, and a strong last frame of it alone amid the result. Add no logos or lettering. ` + carried,
		Video:       `The camera follows one object in the scene as it is put to the use it is made for, bringing out its shape and surface, then a strong last frame of it alone amid the result, at real-time speed and the picture's own energy, with crisp sound.`},
	{ID: "animate:stop-motion", Name: "Stop Motion", Description: "Moves in handmade steps.", Kind: "animate", Group: GroupSocial, Dynamic: true,
		Instruction: `The scene plays in stop motion: everything moves in brisk, handmade, frame-by-frame steps with small jumps between positions, and things in it build, chase, or trick one another in one playful event. ` + lively,
		Video:       `The scene plays in stop motion, everything moving in brisk, handmade, frame-by-frame steps as things chase and trick one another until something topples, the event unfolding at real-time speed with light, tactile sounds.`},
	{ID: "animate:street-interview", Name: "Street Interview", Description: "One question, one good answer.", Kind: "animate", Group: GroupSocial, Dynamic: true, Speech: SpeechAsked,
		Instruction: `A street interview: an adult with a microphone comes in and asks one short question about what is here, and gets a funny or honest answer into the microphone, helped along with whatever is within reach. ` + carried,
		Video:       `A street interview: someone comes in with a microphone and asks one short question, and the subject gives a funny or honest answer into it, showing what they mean with something in the scene, at real-time speed and the picture's own energy, with the sound of the place.`},
	{ID: "animate:to-camera", Name: "Talk to Camera", Description: "Shows the viewer round.", Kind: "animate", Group: GroupSocial, Dynamic: true, Speech: SpeechAsked,
		Instruction: `They talk to the camera like a vlog from where they are, telling the viewer one surprising thing about the place and showing it with their hands. ` + carried,
		Video:       `The subject talks to the camera like a vlog, tells the viewer one surprising thing about the place, and shows it with their hands, at real-time speed and the picture's own energy, with the sound of the place.`},

	// Animate: Modifiers
	{ID: "animate:comic-touch", Name: "Comic Touch", Description: "Played for a laugh.", Kind: "animate", Modifier: true, Speech: SpeechOpen,
		Instruction: `Play it for a laugh in what people do, with good timing: a clear set-up, a move that ought to fix it, then the payoff that makes it worse, and an honest scramble rather than mugging.`},
	{ID: "animate:talking", Name: "Dialogue", Description: "People speak.", Kind: "animate", Modifier: true, Needs: NeedSound, Opposes: "animate:no-talking", Speech: SpeechTalk,
		Instruction: `People speak: a short exchange of quoted lines that belongs to what is happening, said on the move while their hands are busy, each line setting off the next action. With one person there, an adult who belongs strides in and joins them.`},
	{ID: "animate:handheld", Name: "Handheld", Description: "Filmed by someone in the scene.", Kind: "animate", Modifier: true, Speech: SpeechOpen,
		Instruction: `The camera is handheld, as if someone in the scene is running with it: it whips after the action, overshoots, corrects, and shakes with their steps.`},
	{ID: "animate:high-energy", Name: "High Energy", Description: "Bigger, faster movement.", Kind: "animate", Modifier: true, Speech: SpeechOpen,
		Instruction: `Make every movement big, fast, and full-bodied, at real-time speed, with no pause between one action and the next.`},
	{ID: "animate:hook-first", Name: "Hook First", Description: "The best moment comes at once.", Kind: "animate", Modifier: true, Speech: SpeechOpen,
		Instruction: `Put the most striking action in the first second, already under way as the clip opens, and let the rest follow from it, each thing setting off the next.`},
	{ID: "animate:music", Name: "Music", Description: "Adds a score.", Kind: "animate", Modifier: true, Speech: SpeechOpen, Needs: NeedSound,
		Instruction: `Add music: a driving score that suits the scene, naming its instruments and tempo, that rises with the action and lands with the last beat.`},
	{ID: "animate:no-talking", Name: "No Talking", Description: "Only natural sound.", Kind: "animate", Modifier: true, Opposes: "animate:talking", Speech: SpeechSilent,
		Instruction: `Nobody speaks. Only the natural sound of the place and the actions is heard, so what people do with their hands and bodies tells the story.`},
	{ID: "animate:long-take", Name: "One Take", Description: "One continuous shot, no cuts.", Kind: "animate", Modifier: true, Speech: SpeechOpen, Opposes: "animate:quick-cuts",
		Instruction: `Film the entire clip as one continuous shot with no cuts, following the action from start to finish.`},
	{ID: "animate:quick-cuts", Name: "Quick Cuts", Description: "Several short shots.", Kind: "animate", Modifier: true, Speech: SpeechOpen, Needs: NeedCuts, Opposes: "animate:long-take",
		Instruction: `Film it as several short shots of the same action, with quick cuts between them, each from a new angle or shot size.`},

	// Edit & Recreate: top level
	{ID: "change:best-fit", Name: "Best Fit", Description: "Brings out what's there.", Kind: "change", Dynamic: true, Open: true,
		Instruction: `Make this picture the best version of itself. Read its subject, place, light, mood, style, and medium, find the two or three things in it that hold it back or are only hinted at, and carry them through with real detail: light with a clear source and direction, materials you could touch, a setting with depth, colors that belong together, and a gesture and expression that say what the moment already says. Keep its own mood, calm or wild, and its own style and medium. The subject's identity, face, and build, and what is going on, stay as they are, and nothing comes in that the picture doesn't suggest. Write it rich and specific, naming each result in concrete visual terms.`},
	{ID: "change:surprise-me", Name: "Surprise Me", Description: "Somewhere you wouldn't expect.", Kind: "change", Dynamic: true, Open: true, Fresh: true,
		Instruction: `Take this picture somewhere nobody would guess from looking at it, and make it feel right once seen. Read its subject, place, light, mood, style, and medium, set aside the first ideas that come to mind and any that would fit another picture just as well, and commit to one bold idea that grows out of a detail only this picture has. It may turn the place, the hour, the season, the scale, the outfit, the action, or the medium, and everything it touches follows: the light, the surfaces, the clothing, and what surrounds the subject. The subject's identity, face, and build stay recognizable. Write it rich and specific, naming each thing that changes by its finished look, its material, its color, and how the light falls on it.`},

	// Edit & Recreate: Fix
	{ID: "change:clean-up", Name: "Remove Clutter", Description: "Clears what competes with them.", Kind: "change", Actions: []string{"edit"}, Group: GroupFix,
		Instruction: `Remove the secondary objects and background clutter that compete with the main subject, rebuilding the covered surfaces to match the surrounding texture, perspective, and light. Keep everything that defines the location, every prop in use, and the subject, framing, and lighting untouched.`},
	{ID: "change:fix-pose", Name: "Fix Pose", Description: "Fixes how people sit and stand.", Kind: "change", Actions: []string{"edit"}, Group: GroupFix,
		Instruction: `Find where a person is placed as no real body could be: weight resting on nothing, a limb or body passing through furniture, a wall, or another person, a twist or bend a body can't hold, or a size that doesn't fit the furniture or room. Describe the smallest fix: one natural posture with their weight on something that can carry it. Preserve identity, outfit, expression, lighting, framing, place, and surrounding details.`},
	{ID: "change:repair-detail", Name: "Fix Flaws", Description: "Repairs every visible flaw.", Kind: "change", Actions: []string{"edit"}, Group: GroupFix,
		Instruction: `Find every visible rendering flaw, such as malformed hands, distorted faces, broken reflections, doubled edges, melted objects, or garbled text, and name each one with the smallest fix that makes it look natural. Preserve identity, pose, lighting, framing, surrounding details, and any intended wording verbatim.`},

	// Edit & Recreate: Outfit & Pose
	{ID: "change:pick-outfit", Name: "Pick for Me", Description: "What suits this picture best.", Kind: "change", Group: GroupOutfit, Dynamic: true, Pick: true,
		Instruction: choose},
	{ID: "change:wardrobe-swap", Name: "Evening Wear", Description: "Dressed for later tonight.", Kind: "change", Group: GroupOutfit, Dynamic: true,
		Instruction: `Dress the subject head to toe for an occasion later tonight that suits them and this place, led by one saturated color the scene does not have yet. ` + redressed},
	{ID: "change:retro-look", Name: "Retro Look", Description: "A past decade that suits them.", Kind: "change", Group: GroupOutfit, Dynamic: true,
		Instruction: `Dress the subject head to toe in a real outfit from the past decade that suits them best, in two of that decade's colors, with hair to match. ` + `Name each garment with its fabric, cut, and color, plus shoes and one accessory, fitted to the pose with real folds. Change nothing else: the face, build, expression, pose, place, lighting, and framing stay exactly as they are.`},
	{ID: "change:sports-gear", Name: "Sports Gear", Description: "Kitted out and in use.", Kind: "change", Group: GroupOutfit, Dynamic: true,
		Instruction: `Dress the subject head to toe in gear for a sport or outdoor pursuit that suits this place, showing signs of use, with one bright color. ` + redressed},
	{ID: "change:streetwear", Name: "Streetwear", Description: "Layered, current, worn their way.", Kind: "change", Group: GroupOutfit, Dynamic: true,
		Instruction: `Dress the subject head to toe in current streetwear chosen for them: a strong outer layer, a relaxed cut, sneakers, and one piece that stands out. ` + redressed},

	// Edit & Recreate: Outfit & Pose, poses
	{ID: "change:mid-laugh", Name: "Laughing", Description: "The whole face in it.", Kind: "change", Group: GroupOutfit, Dynamic: true,
		Instruction: `Catch the subject laughing at something in this scene, with the whole face and shoulders in it. ` + reposed},
	{ID: "change:sitting-down", Name: "Sitting Down", Description: "Settling onto something here.", Kind: "change", Group: GroupOutfit, Dynamic: true,
		Instruction: `Seat the subject on something this place really has, caught as they settle, one hand taking some of the weight. ` + reposed},
	{ID: "change:new-pose", Name: "Walking", Description: "One foot off the ground.", Kind: "change", Group: GroupOutfit, Dynamic: true,
		Instruction: `Catch the subject walking through the place, one foot off the ground, looking where they are going. ` + reposed},

	// Edit & Recreate: Scene, light and weather
	{ID: "change:after-dark", Name: "After Dark", Description: "Night, lit by what's there.", Kind: "change", Group: GroupScene,
		Instruction: `Turn the scene to the middle of the night, dry and still. Replace daylight with the lamps, signs, screens, windows, or flames this location would actually have: say where each one sits, its color, and what it catches on the subject and on nearby surfaces, and let the rest fall into shadow that still shows shapes. ` + keepLit},
	{ID: "change:after-rain", Name: "After Rain", Description: "Wet ground, doubled lights.", Kind: "change", Group: GroupScene,
		Instruction: `Make it just after rain at the hour the scene already has: wet surfaces doubling every light, puddles where the ground dips, drops on glass and leaves, and hair and clothing a little damp if they are outdoors. Indoors, show the rain on the windows and in the light that comes through them. ` + keepLit},
	{ID: "change:low-sun", Name: "Golden Hour", Description: "Low, warm sun from one side.", Kind: "change", Group: GroupScene,
		Instruction: `Relight the scene with low golden sun raking in from one side, with long shadows and every texture picked out. ` + relit},
	{ID: "change:sign-glow", Name: "Neon Glow", Description: "Colour from outside the frame.", Kind: "change", Group: GroupScene,
		Instruction: `Relight the scene with the glow of a neon sign just outside the frame, in one saturated color, with everything it misses left dark. ` + relit},
	{ID: "change:relight", Name: "Window Light", Description: "One window, far side dark.", Kind: "change", Group: GroupScene,
		Instruction: `Relight the scene from a single window to one side, soft on the near side of the subject, with the far side falling into shadow. ` + relit},

	// Edit & Recreate: Scene, places and framing
	{ID: "change:pick-scene", Name: "Pick for Me", Description: "What suits this picture best.", Kind: "change", Actions: []string{"recreate"}, Group: GroupScene, Dynamic: true, Pick: true,
		Instruction: choose},
	{ID: "change:lived-in-room", Name: "At Home", Description: "A room, well used.", Kind: "change", Actions: []string{"recreate"}, Group: GroupScene, Dynamic: true,
		Instruction: `Move the subject, as they are, to a room at home that suits them, with signs of use on everything. ` + resettled},
	{ID: "change:waters-edge", Name: "By the Water", Description: "River, pool, lake, or sea.", Kind: "change", Actions: []string{"recreate"}, Group: GroupScene, Dynamic: true,
		Instruction: `Move the subject, as they are, to the edge of a river, a lake, a pool, or the sea. ` + resettled},
	{ID: "change:city-street", Name: "City Street", Description: "Shopfronts, traffic, passers-by.", Kind: "change", Actions: []string{"recreate"}, Group: GroupScene, Dynamic: true,
		Instruction: `Move the subject, as they are, to a busy city street that suits them, with shopfronts, traffic, and adults passing behind. ` + resettled},
	{ID: "change:close-up", Name: "Close-Up", Description: "Near enough for texture.", Kind: "change", Actions: []string{"recreate"}, Group: GroupScene, Dynamic: true,
		Instruction: `Show the same moment from very close, on the face or on the hands and what they hold, whichever says more here. ` + reframed},
	{ID: "change:from-above", Name: "From Above", Description: "Looking straight down on it.", Kind: "change", Actions: []string{"recreate"}, Group: GroupScene, Dynamic: true,
		Instruction: `Show the same moment from above, looking down from somewhere this place would let a person stand. ` + reframed},
	{ID: "change:reframe", Name: "Low Angle", Description: "From the ground, looking up.", Kind: "change", Actions: []string{"recreate"}, Group: GroupScene, Dynamic: true,
		Instruction: `Show the same moment from low on the ground, looking up, with something of the place rising behind the subject. ` + reframed},
	{ID: "change:small-in-frame", Name: "Wide Shot", Description: "Far back, the place around.", Kind: "change", Actions: []string{"recreate"}, Group: GroupScene, Dynamic: true,
		Instruction: `Show the same moment from far back, with the subject small in the space around them and the whole place readable. ` + reframed},

	// Edit & Recreate: Social & Creative
	{ID: "change:pick-social", Name: "Pick for Me", Description: "What suits this picture best.", Kind: "change", Group: GroupSocial, Dynamic: true, Pick: true,
		Instruction: choose},
	{ID: "change:collectible-figure", Name: "Collectible Figure", Description: "A boxed toy with accessories.", Kind: "change", Group: GroupSocial, Dynamic: true,
		Instruction: `Turn the subject into a collectible toy figure standing in its window box: glossy molded plastic, visible joints, and three or four tiny accessories taken from the picture, each in its own molded slot. Keep their look and outfit recognizable. ` + unlettered},
	{ID: "change:digicam-night-out", Name: "Digicam Night Out", Description: "Early-2000s flash and party mess.", Kind: "change", Group: GroupSocial, Dynamic: true, Aspect: "9:16",
		Instruction: `Make it a snapshot from a night out on an early-2000s compact digital camera: harsh direct flash, blown highlights, a dark background with party mess and other adults half in frame, slight noise, and a tilted, careless framing. ` + themselves + " " + unlettered},
	{ID: "change:double-exposure", Name: "Double Exposure", Description: "A second scene inside their shape.", Kind: "change", Group: GroupSocial, Dynamic: true,
		Instruction: `Make it a double exposure: the subject's clean silhouette filled with a second scene that belongs to them, its light and edges following their profile, against a plain pale background. ` + themselves},
	{ID: "change:magazine-cover", Name: "Magazine Cover", Description: "A posed cover shot.", Kind: "change", Group: GroupSocial, Dynamic: true,
		Instruction: `Make it a magazine cover photograph: a confident pose, a strong look straight at the lens, one bold background color, and crisp studio light. Frame it from the chest up, with the whole head in the middle third of the picture's height and only that plain background filling the top quarter, where the masthead goes. ` + themselves + " " + titled},
	{ID: "change:miniature-world", Name: "Miniature World", Description: "A tiny handmade model.", Kind: "change", Group: GroupSocial, Dynamic: true,
		Instruction: `Rebuild the whole scene as a tiny handmade model on a tabletop: painted figures, card and foam buildings, bits of moss and wire, visible glue and brush marks, and shallow focus that gives its size away. Keep who and what is in it recognizable. ` + unlettered},
	{ID: "change:movie-poster", Name: "Movie Poster", Description: "One dramatic scene from a film.", Kind: "change", Group: GroupSocial, Dynamic: true,
		Instruction: `Make the picture one dramatic scene from a film it could belong to: the subject at the height of a crisis or a triumph, a looming background, heavy atmosphere, and two strong contrasting colors. ` + themselves + " " + titled},
	{ID: "change:paparazzi", Name: "Paparazzi", Description: "Caught by a long lens and flash.", Kind: "change", Group: GroupSocial, Dynamic: true, Aspect: "9:16",
		Instruction: `Catch the subject on the move by a paparazzi photographer: a long lens from across the street, hard flash, one hand half raised, a blurred shoulder or car door in the foreground, and slightly missed framing. ` + themselves + " " + unlettered},
	{ID: "change:thumbnail", Name: "Thumbnail", Description: "Readable at a tiny size.", Kind: "change", Group: GroupSocial, Dynamic: true, Aspect: "16:9",
		Instruction: `Make it a video thumbnail that reads at a tiny size: the subject's face large with a huge expression, one clear object that tells the story held up or pointed at, strong contrast, saturated color, and a simple background. ` + themselves + " " + unlettered},

	// Edit & Recreate: Social & Creative, recreate only
	{ID: "change:mirror-selfie", Name: "Mirror Selfie", Description: "Phone in hand, room and all.", Kind: "change", Actions: []string{"recreate"}, Group: GroupSocial, Dynamic: true, Aspect: "9:16",
		Instruction: `Make it a mirror selfie, and say plainly that the whole picture is a reflection in a mirror this place would have. The mirror's frame runs around all four sides of the picture. Inside it the subject faces the glass and holds up a phone at chest height, its back and camera facing the lens and its screen turned toward them, their eyes on that screen, with the room reflected behind them and a few smudges on the glass. Show only one of them, and nobody in front of the mirror. ` + themselves + " " + unlettered},

	// Edit & Recreate: Style, photographs
	{ID: "change:black-and-white", Name: "Black & White Photo", Description: "Deep blacks, visible grain.", Kind: "change", Group: GroupStyle,
		Instruction: `Render the same scene as a black-and-white photograph with deep blacks, bright highlights, a full range of grays, and visible grain. ` + shot},
	{ID: "change:cinema-film", Name: "Cinematic Still", Description: "A frame from a film.", Kind: "change", Group: GroupStyle,
		Instruction: `Render the same scene as a still from a feature film: 35mm film, cool shadows against warm lamps, a red glow around bright lights, fine grain, and shallow focus. ` + shot},
	{ID: "change:film-look", Name: "Film Photo", Description: "Warm, soft 35mm.", Kind: "change", Group: GroupStyle,
		Instruction: `Render the same scene as a candid 35mm photograph on warm color negative film: soft pastel highlights, visible grain, and corners that fall softer and dimmer. ` + shot},
	{ID: "change:phone-snapshot", Name: "Phone Snapshot", Description: "Ordinary, sharp, unposed.", Kind: "change", Group: GroupStyle,
		Instruction: `Render the same scene as an ordinary phone snapshot: everything in focus, plain available light, true everyday color, slightly careless framing, and no styling at all. ` + shot},
	{ID: "change:studio-photo", Name: "Studio Photo", Description: "Clean backdrop, shaped light.", Kind: "change", Group: GroupStyle,
		Instruction: `Render the same subject as a studio photograph: a seamless backdrop in one plain color, a large soft key light from one side, a thin rim light, and crisp detail. ` + `Keep real skin and surface texture. Keep the subject's identity, pose, outfit, and any prop in use, and add no borders or text.`},

	// Edit & Recreate: Style, art
	{ID: "change:cartoon-3d", Name: "3D Cartoon", Description: "A frame from an animated film.", Kind: "change", Group: GroupStyle,
		Instruction: `Remake the same scene as a frame from a 3D animated film: rounded, simplified shapes, large expressive eyes, soft subsurface skin, tactile cloth, and warm, colorful light. ` + remade},
	{ID: "change:anime", Name: "Anime", Description: "Clean lines, painted skies.", Kind: "change", Group: GroupStyle,
		Instruction: `Remake the same scene as a hand-drawn anime frame: clean ink lines, flat cel shading with one hard shadow, expressive eyes, and a painted background. ` + remade},
	{ID: "change:clay", Name: "Clay Animation", Description: "Figures on a handmade set.", Kind: "change", Group: GroupStyle,
		Instruction: `Remake the same scene as a stop-motion set of clay figures: rounded forms with fingerprints in them, hand-built props, and small-scale studio light. ` + remade},
	{ID: "change:comic-book", Name: "Comic Book", Description: "Bold inks and halftone dots.", Kind: "change", Group: GroupStyle,
		Instruction: `Remake the same scene as a single comic book panel: bold black inks of varied weight, flat bright colors, halftone dots in the shadows, and dramatic spotted blacks, with no speech balloons or lettering. ` + remade},
	{ID: "change:new-visual-treatment", Name: "Oil Painting", Description: "Thick knife and brush marks.", Kind: "change", Group: GroupStyle,
		Instruction: `Remake the same scene as a thick oil painting: visible knife and brush marks, ridges of paint catching the light, and color mixed on the canvas. ` + remade},
	{ID: "change:coloured-pencil", Name: "Pencil Sketch", Description: "A sketchbook page.", Kind: "change", Group: GroupStyle,
		Instruction: `Remake the same scene as a pencil sketch on a sketchbook page: layered strokes that follow each form, smudged shading, paper grain showing through, and edges left unfinished. ` + remade},
	{ID: "change:watercolour", Name: "Watercolour", Description: "Loose washes on wet paper.", Kind: "change", Group: GroupStyle,
		Instruction: `Remake the same scene as a watercolor painting: loose transparent washes that bleed into one another, white paper left for the lights, and a few crisp dark strokes for detail. ` + remade},
}
