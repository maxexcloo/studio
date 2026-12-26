package library

// How each family of built-in templates ends, after the one direction a template names.
const (
	everydayBeats = `Play it in 1 to 2 connected beats that fill the clip and end cleanly. Give the movement weight, with clothing, hair, and nearby objects answering it, and match the expression to the opening image's mood rather than forcing a smile or theatrical reaction. The camera keeps the action in view at the subject's pace. Real-time speed, with the sounds the place and the action would make.`
	actionBeats   = `Show the anticipation, the move, and where it lands, with the whole body committed to it. Something in the scene is visibly changed by it: knocked, splashed, scattered, or left swinging. The camera follows the action in one unbroken shot. Real-time speed, with the sounds of effort, contact, and impact.`
	surpriseBeats = `The surprise belongs to this place and is physically plausible; nothing appears from nowhere. Stay on the subject's reaction to the end of the clip and give it a clear beginning and end: a flinch, a laugh, a grab, a retreat, or a second look. The camera reframes once to keep both the cause and the reaction in view. Real-time speed, natural sound.`
	cameraMove    = `Name the move, its direction, and what comes into view because of it, and let it carry the whole clip. The subject keeps doing one simple, purposeful thing throughout rather than standing still, and near, middle, and far things move past each other at different speeds. Real-time speed, with the ambient sound of the place.`
	spokenLines   = `Give them one or two quoted lines about what is in front of them, in one unbroken take, in natural voices matched to the people and the place (naming an accent only when the scene implies one), and anchor each line to a gesture: a glance, a nudge, something handed over, a shrug. If only one person is in frame, NEVER make them talk, mutter, or whisper to themselves and never have anyone reply from outside the frame; let the same feeling show through silent acting instead. Real-time speed, with the sound of the room.`
	silentActing  = `Nobody speaks: the face, the hands, and the pauses carry it, in one unbroken take with the camera close enough to read them. Real-time speed, with the sound of the room.`
	changeCrosses = `Say where the change comes from, which way it travels, and what it does to skin, fabric, and surfaces. Play it over 2 to 3 beats: before, the change arriving, and what the subject does about it with their whole body. The camera moves once, with the change. Real-time speed, with the sound of the change itself.`

	relit     = `Say where the light sits and its color, which side of the face, which folds of clothing, and which surfaces it catches, and where the shadows fall. Use only that one light logic and make the change plain at a glance. ` + keepLit
	keepLit   = `Change nothing else: the face, hair, build, expression, pose, outfit, place, and framing stay exactly as the prompt has them.`
	redressed = `Name each garment with its fabric, cut, and color, plus shoes and one accessory, and fit them to the current pose with real folds, weight, and creases. Change nothing else: the face, hair, build, expression, pose, place, lighting, and framing stay exactly as the prompt has them.`
	resettled = `Describe the new place by what is in it: the ground underfoot, the nearest wall or the horizon, a few objects that belong there, and where its light comes from. Have the subject touch the place, leaning, sitting, holding, or standing in it, with its light on them. Change nothing else: the face, hair, build, outfit, visual style, and shot size stay exactly as the prompt has them.`
	reposed   = `Say where their weight is, what each hand is doing, where they are looking, and how hair and clothing follow the movement. They are caught in the act, not posing for the camera. Change nothing else: the face, hair, build, outfit, place, lighting, and style stay exactly as the prompt has them.`
	reframed  = `State the shot size, the camera's height, how wide or long the lens feels, and what is sharp and what is soft. Change nothing else: the subject, outfit, action, place, and lighting stay exactly as the prompt has them.`
	remade    = `Commit to that one craft and let it simplify the detail the way the medium really would. Keep the subject, pose, composition, place, and action recognizable.`
	onFilm    = `Keep the framing unpolished, as if caught by someone who was there, with real skin and surface texture. Keep the subject's identity, pose, outfit, setting, and action, and add no borders, date stamps, or text.`
)

// intimateTemplates are the built-in templates offered only to accounts with Uncensored Models.
var intimateTemplates = []Template{
	{ID: "change:off-the-shoulder", Name: "Off the Shoulder", Description: "Slipped, loosened or drawn aside.", Kind: "change", Group: GroupOutfit, Uncensored: true,
		Instruction: `Loosen or slip the subject's clothing: draw one edge aside, let a strap fall, leave a garment open or half removed, and say what that shows and how the fabric sits. ` + redressed},
	{ID: "change:reclining", Name: "Reclining", Description: "Stretched out or lying back.", Kind: "change", Group: GroupPose, Uncensored: true,
		Instruction: `Catch the subject stretched out, lying back, or reclining on what the scene offers, with their weight settling into it. ` + reposed},
	{ID: "change:close-together", Name: "Close Together", Description: "Two people drawn near.", Kind: "change", Group: GroupPose, Uncensored: true,
		Instruction: `Bring a second person into frame close to the subject, their bodies touching or nearly so, and let what passes between them show in face and hands. ` + reposed},
	{ID: "animate:undress", Name: "Undress", Description: "A garment comes off.", Kind: "animate", Group: GroupAction, Uncensored: true,
		Instruction: `The subject draws off one garment and lets it fall away, unhurried, finishing with it gone. ` + everydayBeats,
		Video:       `The subject draws off one garment and lets it fall away, unhurried, with skin and fabric catching the light; the camera stays close in one unbroken shot at real-time speed, with the rustle of cloth and the sounds of the room.`},
}

// systemTemplates are the built-in Improve Prompt, Animate and Edit & Recreate change templates, each
// taking one direction, followed by the intimate ones. Each is seeded as a Library record that can
// be edited and restored (seedTemplates).
var systemTemplates = append([]Template{
	// Improve Prompt
	{ID: "improve:tidy", Name: "Tidy", Description: "Cleans up wording, adds nothing.", Kind: "improve",
		Instruction: `Clean up spelling, grammar, and phrasing, and format the prompt for the model's guide. Merge loose notes and corrections into one coherent request, letting later notes override earlier ones and describing each subject once. Keep every subject, detail, style, and quoted text exactly as given, and add nothing new.`},
	{ID: "improve:enhance", Name: "Enhance", Description: "Makes what's there specific.", Kind: "improve",
		Instruction: `Keep the exact subject, setting, action, and style, and turn every vague word into something a camera would record: an adjective becomes the material, color, or wear it stands for, a mood becomes the posture, expression, and light that show it, and "nice light" becomes a named source with its direction. Say where the subject sits in the frame and what their hands and eyes are doing. Add at most three small details that already belong to this scene, never a new subject, a new place, or a twist.`},
	{ID: "improve:creative", Name: "Creative", Description: "Builds a scene around the idea.", Kind: "improve",
		Instruction: `Keep the requested subject, action, and any named style, and decide everything left open as a photographer on location would, in plain nouns rather than mood words. Set aside the first answer that comes to mind for this subject, and warm golden light with it, and take one that is just as true and less expected. Catch the subject in the middle of something, looking at what they are doing rather than at the camera unless the prompt asks otherwise. Where no place is given, set it somewhere this subject would actually spend an ordinary day and name three things found there. Light it from one named source that the place really has, and say what it falls on and what it leaves dark. Put the camera where a person could stand, and say how near, how high, and what is in front of the lens. Add one small thing that hints at what happened just before, and one honest imperfection such as a crease, a smudge, a stray hair, or clutter. Keep it one scene with one subject of attention.`},
	{ID: "improve:fix", Name: "Fix Issues", Description: "Fixes counts, hands and text.", Kind: "improve", Modifier: true,
		Instruction: `Resolve ambiguities that image models mishandle: exact counts, which hand holds or touches what, left-and-right placement, clear spatial separation, and clean silhouettes. Quote any text meant to appear verbatim and state where and how it is rendered. Leave the subject, style, and mood unchanged.`},

	// Animate: Everyday
	{ID: "animate:living", Name: "Come Alive", Description: "Finishes what the still began.", Kind: "animate", Group: GroupEveryday,
		Instruction: `Read what the opening frame has caught the subject in the middle of, and play it through: they finish what their hands or body have begun, then turn to the next thing. ` + everydayBeats,
		Video:       `The subject finishes the action the picture caught them in and turns to the next thing, at real-time speed, with clothing and hair moving naturally and the sounds of the place.`},
	{ID: "animate:notice", Name: "Notice Something", Description: "Something catches their eye.", Kind: "animate", Group: GroupEveryday,
		Instruction: `The subject notices something already in the scene, goes to it, and reacts to what they find. ` + everydayBeats,
		Video:       `The subject notices something in the scene, goes over to it, and reacts to what they find, at real-time speed, with natural movement and the sounds of the place.`},
	{ID: "animate:set-off", Name: "Set Off", Description: "They cross to somewhere visible.", Kind: "animate", Group: GroupEveryday,
		Instruction: `The subject sets off across the space toward something visible in it, and gets there. ` + everydayBeats,
		Video:       `The subject sets off across the space toward something visible in it and arrives, the camera keeping pace, at real-time speed with footsteps and the sounds of the place.`},
	{ID: "animate:use-something", Name: "Use Something", Description: "Uses something within reach.", Kind: "animate", Group: GroupEveryday,
		Instruction: `The subject picks up, opens, pours, puts on, or uses one thing within reach, and we see what comes of it. ` + everydayBeats,
		Video:       `The subject picks up an object within reach and uses it, with a clear result, at real-time speed, with natural hand movement and the sounds it makes.`},

	// Animate: Action
	{ID: "animate:dance", Name: "Dance", Description: "Hair and clothing fly.", Kind: "animate", Group: GroupAction,
		Instruction: `The subject breaks out of the opening pose into dancing, hard enough that hair and clothing fly. ` + actionBeats,
		Video:       `The subject breaks into energetic, full-body dancing, hair and clothing flying, stirring what is around them; the camera moves with them in one unbroken shot at real-time speed, with the sound of steps.`},
	{ID: "animate:drop-roll", Name: "Drop & Roll", Description: "Under, over or past obstacles.", Kind: "animate", Group: GroupAction,
		Instruction: `The subject drops, rolls, slides, or vaults past something that is in the way. ` + actionBeats,
		Video:       `The subject drops and rolls or vaults past an obstacle in the scene with real weight, scattering something on the way; the camera holds low as they pass, at real-time speed, with sounds of effort and impact.`},
	{ID: "animate:action", Name: "Run & Jump", Description: "A sprint, then a leap.", Kind: "animate", Group: GroupAction,
		Instruction: `The subject breaks from the opening pose into a run across the space, and jumps or climbs what is at the end of it. ` + actionBeats,
		Video:       `The subject breaks into a run and leaps with real weight and follow-through, splashing or scattering something as they land; the camera tracks alongside in one unbroken shot at real-time speed, with sounds of effort and impact.`},
	{ID: "animate:struggle", Name: "Struggle", Description: "Against wind, water or weight.", Kind: "animate", Group: GroupAction,
		Instruction: `The subject wrestles with wind, water, or a load heavier than expected, nearly loses, and gets the better of it. ` + actionBeats,
		Video:       `The subject strains against wind, water, or a heavy load, slips, then gets the better of it; the camera follows handheld in one unbroken shot at real-time speed, with sounds of effort.`},
	{ID: "animate:swing-throw", Name: "Swing & Throw", Description: "Hurls something within reach.", Kind: "animate", Group: GroupAction,
		Instruction: `The subject swings, throws, lifts, or spins something within reach, putting their back into it. ` + actionBeats,
		Video:       `The subject winds up and throws or swings something within reach, and it lands with force; the camera whips round to catch the landing in one unbroken shot at real-time speed, with the sound of impact.`},

	// Animate: Surprise
	{ID: "animate:distraction", Name: "Distraction", Description: "Something calls them away.", Kind: "animate", Group: GroupSurprise,
		Instruction: `Start naturally from the opening frame, then the subject spots something outside the frame and drops what they were doing. ` + surpriseBeats,
		Video:       `The moment begins naturally, then the subject spots something outside the frame and drops what they were doing to look; the camera reframes once on their reaction, at real-time speed with natural sound.`},
	{ID: "animate:mishap", Name: "Mishap", Description: "Something slips or spills.", Kind: "animate", Group: GroupSurprise,
		Instruction: `Start naturally from the opening frame, then something within reach slips, tips, spills, snaps, or springs open. ` + surpriseBeats,
		Video:       `The moment begins naturally, then something within reach slips and spills, and the subject grabs for it and reacts; the camera reframes once to catch it, at real-time speed with natural sound.`},
	{ID: "animate:plot-turn", Name: "Better or Worse", Description: "Goes unlike they expected.", Kind: "animate", Group: GroupSurprise,
		Instruction: `Start naturally from the opening frame, then what the subject is doing suddenly goes much better or much worse than they expected. ` + surpriseBeats,
		Video:       `The subject carries on with what they are doing until it suddenly goes unlike they expected, and their face and body show it; the camera reframes once, at real-time speed with natural sound.`},
	{ID: "animate:twist", Name: "Unexpected Visitor", Description: "Something small wanders in.", Kind: "animate", Group: GroupSurprise,
		Instruction: `Start naturally from the opening frame, then something small arrives from outside the frame, such as an animal, a ball, a gust of leaves, or a splash. ` + surpriseBeats,
		Video:       `The moment begins naturally, then a small animal or object comes in from outside the frame and the subject reacts with a clear change of expression and movement; the camera reframes once to catch it, at real-time speed with natural sound.`},

	// Animate: Camera
	{ID: "animate:arc", Name: "Arc Around", Description: "Circles part-way round them.", Kind: "animate", Group: GroupCamera,
		Instruction: `The camera makes one smooth arc of less than a quarter turn around the subject. ` + cameraMove,
		Video:       `The camera arcs smoothly part of the way around the subject, the background sliding behind them, while they carry on with a simple action at real-time speed, with the ambient sound of the place.`},
	{ID: "animate:crane", Name: "Crane Up", Description: "Rises to show the place.", Kind: "animate", Group: GroupCamera,
		Instruction: `The camera cranes up and back from the subject to take in the surroundings. ` + cameraMove,
		Video:       `The camera cranes up and back from the subject, revealing the surroundings, while they carry on with a simple action at real-time speed, with the ambient sound of the place.`},
	{ID: "animate:cinematic", Name: "Dolly Forward", Description: "Moves in past the foreground.", Kind: "animate", Group: GroupCamera,
		Instruction: `The camera dollies forward through the space, past something in the foreground, toward the subject. ` + cameraMove,
		Video:       `The camera dollies smoothly forward past foreground objects toward the subject, revealing more of the place, while they carry on with a simple action at real-time speed, with the ambient sound of the place.`},
	{ID: "animate:pull-back", Name: "Pull Back", Description: "Out through a doorway.", Kind: "animate", Group: GroupCamera,
		Instruction: `The camera pulls back from the subject through a doorway, window, or gap, until that opening frames them. ` + cameraMove,
		Video:       `The camera pulls back from the subject through a doorway or gap that comes to frame them, while they carry on with a simple action at real-time speed, with the ambient sound of the place.`},
	{ID: "animate:push-in", Name: "Push In", Description: "Wide to close.", Kind: "animate", Group: GroupCamera,
		Instruction: `The camera pushes in steadily from the opening framing to close on the hands or the face. ` + cameraMove,
		Video:       `The camera pushes in steadily until it is close on the hands or face, while the subject carries on with a simple action at real-time speed, with the ambient sound of the place.`},
	{ID: "animate:tilt", Name: "Tilt", Description: "Away, then back to them.", Kind: "animate", Group: GroupCamera,
		Instruction: `The camera leaves the subject for the ground or the sky, then tilts back to find them a moment further on in what they are doing. ` + cameraMove,
		Video:       `The camera tilts away to the ground or sky and back to the subject, now further on in a simple action, at real-time speed, with the ambient sound of the place.`},
	{ID: "animate:sideways", Name: "Track Sideways", Description: "Near things slide past.", Kind: "animate", Group: GroupCamera,
		Instruction: `The camera tracks sideways past the subject, with near objects sliding across the frame. ` + cameraMove,
		Video:       `The camera tracks sideways past the subject with near objects sliding across the frame, while they carry on with a simple action at real-time speed, with the ambient sound of the place.`},

	// Animate: Acting
	{ID: "animate:banter", Name: "Banter", Description: "Two people tease each other.", Kind: "animate", Group: GroupActing,
		Instruction: `Two people visibly in frame together share a short, wry exchange, each amused by the other. ` + spokenLines,
		Video:       `Two people in frame tease each other with a short line each and a shared smile, or one alone is quietly amused by what they are doing, in one unbroken take at real-time speed with the sound of the room.`},
	{ID: "animate:dialogue", Name: "Conversation", Description: "Two people talk, unforced.", Kind: "animate", Group: GroupActing,
		Instruction: `Two people visibly in frame together share a short, warm, unforced exchange. ` + spokenLines,
		Video:       `In one unbroken take, two people in frame share a short, warm exchange of one line each, or one alone carries the clip through silent acting and purposeful movement, at real-time speed with the sound of the room.`},
	{ID: "animate:secret", Name: "Secret", Description: "One leans in to whisper.", Kind: "animate", Group: GroupActing,
		Instruction: `Two people visibly in frame together share a secret: one leans in and speaks low, and the other takes it in. ` + spokenLines,
		Video:       `One person leans in and says a short line in a low voice while the other reacts, or one alone glances round and hides something, in one unbroken take at real-time speed with the sound of the room.`},

	// Animate: Acting, without words
	{ID: "animate:interrupted", Name: "Interrupted", Description: "They decide whether to mind.", Kind: "animate", Group: GroupActing,
		Instruction: `Something in the scene interrupts the subject, and they decide whether to mind. ` + silentActing,
		Video:       `Something in the scene interrupts the subject, who pauses, decides whether to mind, and shows it, without speaking, in one unbroken take at real-time speed with the sound of the room.`},
	{ID: "animate:ritual", Name: "Small Ritual", Description: "A private habit, with care.", Kind: "animate", Group: GroupActing,
		Instruction: `The subject carries out a small private ritual with care, from its first gesture to its last. ` + silentActing,
		Video:       `The subject carries out a small private ritual with care, without speaking, in one unbroken take at real-time speed with the sound of the room.`},
	{ID: "animate:realization", Name: "Sudden Thought", Description: "An idea lands; they act.", Kind: "animate", Group: GroupActing,
		Instruction: `A thought visibly arrives on the subject's face, and they act on it. ` + silentActing,
		Video:       `A thought visibly arrives on the subject's face and they act on it, without speaking, in one unbroken take at real-time speed with the sound of the room.`},
	{ID: "animate:try-again", Name: "Try Again", Description: "They fail, then manage it.", Kind: "animate", Group: GroupActing,
		Instruction: `The subject tries something with what is in front of them, gets it wrong, and tries again. ` + silentActing,
		Video:       `The subject tries something, gets it wrong, and tries again with better luck, without speaking, in one unbroken take at real-time speed with the sound of the room.`},

	// Animate: Lighting & Weather
	{ID: "animate:atmosphere", Name: "Cloud Passes", Description: "A shadow cools the scene.", Kind: "animate", Group: GroupLighting,
		Instruction: `The shadow of a cloud slides over the scene and the colors cool, and the subject notices. ` + changeCrosses,
		Video:       `The shadow of a cloud slides over the place, cooling its colors, while the subject notices and responds with a clear movement; the camera moves once with it, at real-time speed with the sound of the place.`},
	{ID: "animate:drifting-mist", Name: "Drifting Mist", Description: "Steam or smoke rolls in.", Kind: "animate", Group: GroupLighting,
		Instruction: `Steam, smoke, mist, or dust drifts in and thins the view, and the subject moves through it. ` + changeCrosses,
		Video:       `Mist or steam drifts in and thins the view while the subject moves through it; the camera moves once with it, at real-time speed with the sound of the place.`},
	{ID: "animate:gust", Name: "Gust of Wind", Description: "Takes hold of loose things.", Kind: "animate", Group: GroupLighting,
		Instruction: `A gust gets up and takes hold of everything loose, and the subject has to deal with it. ` + changeCrosses,
		Video:       `A gust gets up and takes hold of hair, clothing, and everything loose while the subject braces and grabs at it; the camera moves once with it, at real-time speed with the sound of wind.`},
	{ID: "animate:lights-change", Name: "Lights Change", Description: "Flicker, then change.", Kind: "animate", Group: GroupLighting,
		Instruction: `The lights of the place come on, flicker, or go out, and the subject responds to the new light. ` + changeCrosses,
		Video:       `The lights of the place flicker and change, altering every color, while the subject looks up and responds; the camera moves once with the change, at real-time speed with its sound.`},
	{ID: "animate:passing-lights", Name: "Passing Lights", Description: "Headlights sweep through.", Kind: "animate", Group: GroupLighting,
		Instruction: `The lights of a passing vehicle sweep through the scene, and the subject follows them with their eyes. ` + changeCrosses,
		Video:       `The lights of a passing vehicle sweep across the subject and the place, shadows swinging, while the subject turns to follow them; the camera moves once with them, at real-time speed with the sound of the vehicle.`},
	{ID: "animate:rain", Name: "Rain Starts", Description: "Surfaces darken and shine.", Kind: "animate", Group: GroupLighting,
		Instruction: `Rain starts, surfaces darken and begin to shine, and the subject does something about it. ` + changeCrosses,
		Video:       `Rain starts, darkening surfaces until they shine, while the subject looks up and takes cover or lets it fall; the camera moves once with the change, at real-time speed with the sound of rain.`},
	{ID: "animate:sun-breaks", Name: "Sun Breaks Through", Description: "Light sweeps the scene.", Kind: "animate", Group: GroupLighting,
		Instruction: `The sun comes out from behind cloud and a hard edge of light moves across everything, reaching the subject. ` + changeCrosses,
		Video:       `The sun comes out and an edge of light travels across the place onto the subject, who turns toward it; the camera moves once with it, at real-time speed with the sound of the place.`},

	// Animate: Modifiers
	{ID: "animate:long-take", Name: "One Take", Description: "One continuous shot, no cuts.", Kind: "animate", Modifier: true,
		Instruction: `Film the entire clip as one continuous shot with no cuts. Use a single steady frame or one smooth, motivated camera move to follow the action from start to finish.`},
	{ID: "animate:slow-motion", Name: "Slow Motion", Description: "Slow, lingering motion.", Kind: "animate", Modifier: true,
		Instruction: `Play the clip in lush slow motion instead of real-time speed. Let the key movement unfold slowly enough to feel every detail: hair and fabric lifting and folding, light sliding across surfaces, and droplets, dust, or sparks hanging in the air. Keep the motion fluid and weighty, choose an action that fits the clip's length at this speed, and slow the sound to match.`},

	// Edit & Recreate: Clean Up
	{ID: "change:repair-detail", Name: "Fix Flaws", Description: "Repairs one visible flaw.", Kind: "change", Actions: []string{"edit"}, Group: GroupCleanUp,
		Instruction: `Find the most noticeable rendering flaw, such as malformed hands, distorted faces, broken reflections, doubled edges, or garbled text, and describe the smallest fix that makes it look natural. Preserve identity, pose, lighting, framing, surrounding details, and any intended wording verbatim.`},
	{ID: "change:fix-pose", Name: "Fix Pose", Description: "Fixes how people sit and stand.", Kind: "change", Actions: []string{"edit"}, Group: GroupCleanUp,
		Instruction: `Find where a person is placed as no real body could be: weight resting on nothing, a limb or body passing through furniture, a wall, or another person, a twist or bend a body can't hold, or a size that doesn't fit the furniture or room. Describe the smallest fix: one natural posture with their weight on something that can carry it. Preserve identity, outfit, expression, lighting, framing, place, and surrounding details.`},
	{ID: "change:clean-up", Name: "Clean Up", Description: "Removes background clutter.", Kind: "change", Actions: []string{"edit"}, Group: GroupCleanUp,
		Instruction: `Remove the secondary objects or background clutter that compete with the main subject, rebuilding the covered surfaces to match the surrounding texture, perspective, and light. Keep everything that defines the location, every prop in use, and the subject, framing, and lighting untouched.`},

	// Edit & Recreate: Lighting & Weather
	{ID: "change:backlight", Name: "Backlight", Description: "A bright edge behind them.", Kind: "change", Group: GroupLighting,
		Instruction: `Relight the scene from behind the subject, leaving a thin bright edge around them and a dim front. ` + relit},
	{ID: "change:bounce-light", Name: "Bounce Light", Description: "Glows up from below.", Kind: "change", Group: GroupLighting,
		Instruction: `Relight the scene with light bouncing up from a floor, table, or water in front of the subject, soft on the underside of everything. ` + relit},
	{ID: "change:dappled-light", Name: "Dappled Light", Description: "Patches through leaves.", Kind: "change", Group: GroupLighting,
		Instruction: `Relight the scene with one hard source broken into patches by the blinds, leaves, or grille this place would have. ` + relit},
	{ID: "change:flash", Name: "Flash", Description: "Hard, direct, dark behind.", Kind: "change", Group: GroupLighting,
		Instruction: `Relight the scene with hard direct flash from the camera's position: bright, flat, and crisp on the subject, with a tight shadow just behind them and a dark background. ` + relit},
	{ID: "change:lamplight", Name: "Lamplight", Description: "One lamp inside the frame.", Kind: "change", Group: GroupLighting,
		Instruction: `Relight the scene from one lamp, candle, or screen inside the frame, close to the subject, with the light falling off quickly into the room. ` + relit},
	{ID: "change:low-sun", Name: "Low Sun", Description: "Raking in from one side.", Kind: "change", Group: GroupLighting,
		Instruction: `Relight the scene with low sun raking in from one side, with long shadows and every texture picked out. ` + relit},
	{ID: "change:sign-glow", Name: "Sign Glow", Description: "Colour from outside the frame.", Kind: "change", Group: GroupLighting,
		Instruction: `Relight the scene with the colored glow of a sign just outside the frame, in one saturated color, with everything it misses left dark. ` + relit},
	{ID: "change:relight", Name: "Window Light", Description: "One window, far side dark.", Kind: "change", Group: GroupLighting,
		Instruction: `Relight the scene from a single window to one side, soft on the near side of the subject, with the far side falling into shadow. ` + relit},

	// Edit & Recreate: Lighting & Weather, by hour and weather
	{ID: "change:after-dark", Name: "After Dark", Description: "Night, lit by what's there.", Kind: "change", Group: GroupLighting,
		Instruction: `Turn the scene to the middle of the night, dry and still. Replace daylight with the lamps, signs, screens, windows, or flames this location would actually have: say where each one sits, its color, and what it catches on the subject and on nearby surfaces, and let the rest fall into shadow that still shows shapes. ` + keepLit},
	{ID: "change:after-rain", Name: "After Rain", Description: "Wet ground, doubled lights.", Kind: "change", Group: GroupLighting,
		Instruction: `Make it just after rain at the hour the scene already has: wet surfaces doubling every light, puddles where the ground dips, drops on glass and leaves, and hair and clothing a little damp if they are outdoors. Indoors, show the rain on the windows and in the light that comes through them. ` + keepLit},
	{ID: "change:blue-hour", Name: "Blue Hour", Description: "Last light after sunset.", Kind: "change", Group: GroupLighting,
		Instruction: `Turn the scene to the last blue minutes after sunset, with an even, cool sky light over everything and the first lamps or windows this location would have just lit. Say where each one sits, its color, and what it catches. ` + keepLit},
	{ID: "change:mist", Name: "Mist", Description: "Softens the distance.", Kind: "change", Group: GroupLighting,
		Instruction: `Fill the scene with mist: near things clear and dark, each thing farther off paler and softer, and the light spread wide with no hard shadows. Indoors, make it the steam, dust, or haze this place would really have. ` + keepLit},

	// Edit & Recreate: Outfit & Setting, outfits
	{ID: "change:borrowed", Name: "Borrowed Clothes", Description: "Not quite their size.", Kind: "change", Group: GroupOutfit,
		Instruction: `Dress the subject head to toe in clothes borrowed from someone else, chosen with care and not quite fitting. ` + redressed},
	{ID: "change:wardrobe-swap", Name: "Evening Wear", Description: "Dressed for later tonight.", Kind: "change", Group: GroupOutfit,
		Instruction: `Dress the subject head to toe for an occasion later tonight, in one saturated color the scene does not have yet. ` + redressed},
	{ID: "change:seventies", Name: "Seventies Look", Description: "1970s cut, cloth and colour.", Kind: "change", Group: GroupOutfit,
		Instruction: `Dress the subject head to toe in a real 1970s outfit that suits them, in two of that decade's colors. ` + redressed},
	{ID: "change:sports-gear", Name: "Sports Gear", Description: "Kitted out and in use.", Kind: "change", Group: GroupOutfit,
		Instruction: `Dress the subject head to toe in sports or outdoor gear that shows signs of use, with one bright color. ` + redressed},
	{ID: "change:weather-layers", Name: "Weather Layers", Description: "What the weather calls for.", Kind: "change", Group: GroupOutfit,
		Instruction: `Dress the subject head to toe for the weather in the picture, in layers chosen with care, in two colors taken from the surroundings. ` + redressed},
	{ID: "change:work-clothes", Name: "Work Clothes", Description: "Uniform or gear, properly worn.", Kind: "change", Group: GroupOutfit,
		Instruction: `Dress the subject head to toe in the working clothes of a job done in a place like this, with real wear on them. ` + redressed},

	// Edit & Recreate: Outfit & Setting, places
	{ID: "change:back-lane", Name: "Back Lane", Description: "Behind the buildings.", Kind: "change", Actions: []string{"recreate"}, Group: GroupOutfit,
		Instruction: `Move the subject, as they are, to a back lane, yard, or stairwell behind the buildings. ` + resettled},
	{ID: "change:new-setting", Name: "Busy Market", Description: "Others busy behind them.", Kind: "change", Actions: []string{"recreate"}, Group: GroupOutfit,
		Instruction: `Move the subject, as they are, to a market, shop, or cafe with other people busy behind them. ` + resettled},
	{ID: "change:grand-hall", Name: "Grand Hall", Description: "Large, old, nearly empty.", Kind: "change", Actions: []string{"recreate"}, Group: GroupOutfit,
		Instruction: `Move the subject, as they are, to the inside of somewhere large, old, and nearly empty. ` + resettled},
	{ID: "change:lived-in-room", Name: "Lived-In Room", Description: "A home, well used.", Kind: "change", Actions: []string{"recreate"}, Group: GroupOutfit,
		Instruction: `Move the subject, as they are, to a lived-in room at home, with signs of use on everything. ` + resettled},
	{ID: "change:station", Name: "Station", Description: "On the way somewhere.", Kind: "change", Actions: []string{"recreate"}, Group: GroupOutfit,
		Instruction: `Move the subject, as they are, to a station, a platform, or the inside of a train or bus in transit. ` + resettled},
	{ID: "change:waters-edge", Name: "Water's Edge", Description: "Beside river, lake or sea.", Kind: "change", Actions: []string{"recreate"}, Group: GroupOutfit,
		Instruction: `Move the subject, as they are, to the edge of a river, a lake, a pool, or the sea. ` + resettled},

	// Edit & Recreate: Pose & Action
	{ID: "change:adjusting", Name: "Adjusting", Description: "Fixing hair, sleeve or shoe.", Kind: "change", Group: GroupPose,
		Instruction: `Catch the subject fixing their hair, sleeve, collar, or shoe, with their eyes on it. ` + reposed},
	{ID: "change:ducking", Name: "Ducking", Description: "Dodging or shielding their eyes.", Kind: "change", Group: GroupPose,
		Instruction: `Catch the subject ducking, dodging, or shielding their eyes from something this place would throw at them. ` + reposed},
	{ID: "change:leaning", Name: "Leaning", Description: "Weight on something nearby.", Kind: "change", Group: GroupPose,
		Instruction: `Catch the subject leaning on something in the scene and shifting their weight. ` + reposed},
	{ID: "change:looking-away", Name: "Looking Away", Description: "Turning to something unseen.", Kind: "change", Group: GroupPose,
		Instruction: `Catch the subject turning to look at something outside the frame, the head ahead of the shoulders. ` + reposed},
	{ID: "change:mid-laugh", Name: "Mid-Laugh", Description: "Halfway through a sentence.", Kind: "change", Group: GroupPose,
		Instruction: `Catch the subject laughing in the middle of a sentence, with the whole face in it. ` + reposed},
	{ID: "change:new-pose", Name: "Mid-Stride", Description: "One foot off the ground.", Kind: "change", Group: GroupPose,
		Instruction: `Catch the subject in mid-stride, one foot off the ground, looking where they are going. ` + reposed},
	{ID: "change:reaching", Name: "Reaching", Description: "For something, or catching it.", Kind: "change", Group: GroupPose,
		Instruction: `Catch the subject reaching for, catching, or lifting something that belongs in the scene, with their eyes on it. ` + reposed},
	{ID: "change:sitting-down", Name: "Sitting Down", Description: "Halfway into a seat.", Kind: "change", Group: GroupPose,
		Instruction: `Catch the subject halfway through sitting down or getting up, one hand taking some of the weight. ` + reposed},

	// Edit & Recreate: Reframe
	{ID: "change:across-the-room", Name: "Across the Room", Description: "Past something in front.", Kind: "change", Actions: []string{"recreate"}, Group: GroupReframe,
		Instruction: `Show the same moment from across the room or street, past something close and out of focus in the foreground. ` + reframed},
	{ID: "change:close-on-hands", Name: "Close on Hands", Description: "And what they hold.", Kind: "change", Actions: []string{"recreate"}, Group: GroupReframe,
		Instruction: `Show the same moment from very close, on the hands and what they hold or touch. ` + reframed},
	{ID: "change:from-above", Name: "From Above", Description: "Down from stairs or balcony.", Kind: "change", Actions: []string{"recreate"}, Group: GroupReframe,
		Instruction: `Show the same moment from above, looking down from a balcony, ladder, or stairs. ` + reframed},
	{ID: "change:reframe", Name: "Low Angle", Description: "From the ground, looking up.", Kind: "change", Actions: []string{"recreate"}, Group: GroupReframe,
		Instruction: `Show the same moment from low on the ground, looking up. ` + reframed},
	{ID: "change:over-the-shoulder", Name: "Over the Shoulder", Description: "Sees what they see.", Kind: "change", Actions: []string{"recreate"}, Group: GroupReframe,
		Instruction: `Show the same moment from behind the subject's shoulder, seeing what they see. ` + reframed},
	{ID: "change:profile", Name: "Profile", Description: "Side-on, plain behind.", Kind: "change", Actions: []string{"recreate"}, Group: GroupReframe,
		Instruction: `Show the same moment side-on, with the subject in profile against the plainest part of the background. ` + reframed},
	{ID: "change:reflection", Name: "Reflection", Description: "In mirror, window or puddle.", Kind: "change", Actions: []string{"recreate"}, Group: GroupReframe,
		Instruction: `Show the same moment as a reflection in a mirror, window, or puddle this place would have, with the edge of that surface in the frame and only one of each person. ` + reframed},
	{ID: "change:small-in-frame", Name: "Small in Frame", Description: "Far back, the place around.", Kind: "change", Actions: []string{"recreate"}, Group: GroupReframe,
		Instruction: `Show the same moment from far back, with the subject small in the space around them. ` + reframed},

	// Edit & Recreate: Film
	{ID: "change:black-and-white", Name: "Black & White", Description: "Pushed until grain shows.", Kind: "change", Group: GroupFilm,
		Instruction: `Render the same scene as a candid 35mm photograph on black-and-white film pushed until the grain shows, with deep blacks and bright, blooming highlights. ` + onFilm},
	{ID: "change:cinema-film", Name: "Cinema Film", Description: "Red glow around the lights.", Kind: "change", Group: GroupFilm,
		Instruction: `Render the same scene as a 35mm photograph on tungsten cinema film: cool shadows, warm lamps, fine grain, and a red glow around every bright light. ` + onFilm},
	{ID: "change:film-look", Name: "Colour Negative", Description: "Warm, soft 35mm.", Kind: "change", Group: GroupFilm,
		Instruction: `Render the same scene as a candid 35mm photograph on warm color negative film: soft pastel highlights, visible grain, glow around bright areas, and the lens growing softer and darker toward the corners. ` + onFilm},
	{ID: "change:compact-camera", Name: "Compact Camera", Description: "Cheap lens, direct flash.", Kind: "change", Group: GroupFilm,
		Instruction: `Render the same scene as a snapshot from a cheap 35mm compact camera with direct flash: a bright subject, a dark background, visible grain, and a lens that softens toward the corners. ` + onFilm},
	{ID: "change:expired-film", Name: "Expired Film", Description: "Faded, with tinted shadows.", Kind: "change", Group: GroupFilm,
		Instruction: `Render the same scene as a candid 35mm photograph on expired color film: lifted, tinted shadows, faded and shifted color, and coarse, uneven grain. ` + onFilm},
	{ID: "change:instant-film", Name: "Instant Film", Description: "Soft focus, washed colour.", Kind: "change", Group: GroupFilm,
		Instruction: `Render the same scene as an instant-film print: soft focus, washed color, creamy highlights, and gentle falloff toward the corners. ` + onFilm},
	{ID: "change:slide-film", Name: "Slide Film", Description: "Saturated, hard contrast.", Kind: "change", Group: GroupFilm,
		Instruction: `Render the same scene as a candid 35mm photograph on slide film: deep, saturated color, hard contrast, fine grain, and shadows that fall to black. ` + onFilm},

	// Edit & Recreate: Style
	{ID: "change:charcoal", Name: "Charcoal", Description: "Smudged, on rough paper.", Kind: "change", Group: GroupStyle,
		Instruction: `Remake the same scene as a charcoal drawing on rough paper: smudged tones, hard black strokes at the edges, and bare paper for the lights. ` + remade},
	{ID: "change:clay", Name: "Clay Animation", Description: "Figures on a handmade set.", Kind: "change", Group: GroupStyle,
		Instruction: `Remake the same scene as a stop-motion set of clay figures: rounded forms with fingerprints in them, hand-built props, and small-scale studio light. ` + remade},
	{ID: "change:coloured-pencil", Name: "Coloured Pencil", Description: "A sketchbook page.", Kind: "change", Group: GroupStyle,
		Instruction: `Remake the same scene as a colored-pencil sketchbook page: layered strokes that follow each form, paper grain showing through, and edges left unfinished. ` + remade},
	{ID: "change:cut-paper", Name: "Cut Paper", Description: "Collage with torn edges.", Kind: "change", Group: GroupStyle,
		Instruction: `Remake the same scene as a cut-paper collage: flat colored and printed papers with torn edges, overlapping, each casting a thin shadow. ` + remade},
	{ID: "change:gouache", Name: "Gouache", Description: "Flat, chalky colour.", Kind: "change", Group: GroupStyle,
		Instruction: `Remake the same scene as a gouache painting: flat, chalky, opaque color, simple shapes, and visible dry brush at the edges. ` + remade},
	{ID: "change:linocut", Name: "Linocut", Description: "Carved, two inks.", Kind: "change", Group: GroupStyle,
		Instruction: `Remake the same scene as a linocut print in two inks: bold carved shapes, tool marks in the cleared areas, and slightly uneven ink. ` + remade},
	{ID: "change:new-visual-treatment", Name: "Oil Painting", Description: "Thick knife and brush marks.", Kind: "change", Group: GroupStyle,
		Instruction: `Remake the same scene as a thick oil painting: visible knife and brush marks, ridges of paint catching the light, and color mixed on the canvas. ` + remade},
	{ID: "change:risograph", Name: "Risograph", Description: "Misregistered layers of ink.", Kind: "change", Group: GroupStyle,
		Instruction: `Remake the same scene as a risograph poster: three flat inks, coarse halftone dots, and layers printed slightly out of register. ` + remade},
	{ID: "change:woodblock", Name: "Woodblock Print", Description: "Outlined shapes, graded skies.", Kind: "change", Group: GroupStyle,
		Instruction: `Remake the same scene as a Japanese woodblock print: outlined shapes, flat areas of color, wood grain, and a graded sky or background. ` + remade},
}, intimateTemplates...)
