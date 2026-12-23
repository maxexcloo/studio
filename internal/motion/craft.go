package motion

// The film craft a clip's plan draws from, so a writer left to itself doesn't tell every clip the
// same way with the same push-in. Dream balances each against its latest clips, so a value's words
// stay as they are once used.
var (
	// Stories are shapes a few seconds can hold, each open to any subject.
	Stories = []string{
		"setup, turn, payoff: a normal moment is under way, one thing changes it, and the result is seen",
		"reveal: a move of the camera or of someone in the scene uncovers what changes the meaning of what came before",
		"interruption: something under way is cut short by something arriving, and whoever is there reacts",
		"arrival: someone or something comes into the place and takes it in",
		"departure: a last gesture, then leaving the place or the frame",
		"pursuit: one chases or hurries after another, or after a thing getting away, and the gap closes or opens",
		"reversal: whoever has the upper hand loses it in one move",
		"discovery: something is found or noticed, examined, and reacted to",
		"decision: a hesitation between two things, then committing to one",
		"near miss: a mishap almost happens and is saved at the last instant",
		"escalation: the same action three times, bigger each time",
		"gag and button: a small expectation is upended, then a final look or line caps it",
		"transformation: someone or something visibly changes state through a physical cause in the scene",
		"anticipation and release: tension winds up toward one event, then the event lands",
		"exchange: something passes between two in the scene, and how they stand with each other shifts",
		"ritual: a practiced task carried through to its satisfying finish",
		"aftermath: it opens on a consequence, and the reaction shows what caused it",
		"secret: one hides something the viewer can plainly see",
		"callback: the last image echoes the first with one difference",
		"reaction: an event outside the frame is told entirely through a face and body",
	}
	// Cameras are a clip's lead camera move and what motivates it.
	Cameras = []string{
		"a push in, as attention or realization rises",
		"a pull back that reveals the surroundings",
		"a truck alongside the action, with the background sliding past",
		"a pedestal move rising or sinking past something in the foreground",
		"a crane up that reveals the scale of the place",
		"a pan that follows the action or joins two things",
		"a tilt that travels from a detail to a face, or up the height of something",
		"a whip pan to a surprise",
		"a handheld camera close to the action",
		"a gliding Steadicam follow from behind, through the space",
		"a leading track, retreating ahead of whoever moves so the face stays in view",
		"an arc partway around the high point of the moment",
		"a rack focus that moves attention between the foreground and the background",
		"a creeping zoom in from a distance",
		"a crash zoom as punctuation",
		"a point-of-view shot through someone's eyes",
		"a locked-off static camera that lets the performance fill the frame",
		"a low, close tracking shot at the level of feet, hands or wheels",
		"a slow lateral slide past foreground objects",
		"a descending aerial move that finds the action",
	}
	// Lenses are the optics a clip is seen through.
	Lenses = []string{
		"a wide 24mm lens close to the action, with deep space behind",
		"a natural 35mm lens",
		"a 50mm lens at eye level",
		"an 85mm lens with a soft background",
		"a long telephoto lens from far off, the planes stacked and compressed",
		"a macro lens on texture and small things",
		"an anamorphic lens with oval highlights and horizontal flares",
		"shallow focus that isolates one thing",
		"deep focus, with the foreground and background both readable",
		"a wide lens low to the ground",
	}
	// Tones are how a clip plays, in performance, pacing and sound.
	Tones = []string{
		"deadpan comedy: straight faces, a held beat, a dry payoff",
		"quiet drama: small gestures that carry weight, and room tone",
		"suspense: something about to happen, held just long enough",
		"warm slice of life: unguarded, familiar, a little funny",
		"observational documentary: caught as it happens, nobody performing",
		"nature documentary: patient, attentive to behavior",
		"noir: wary glances and hard shadows where the light allows",
		"screwball comedy: quick, overlapping, physical",
		"romance: closeness, glances, an unhurried exchange at natural speed",
		"heist: precise hands, whispers, a clock running",
		"coming-of-age: restless energy and open air",
		"mockumentary: a glance at the camera, an aside",
		"silent-film slapstick: full-body gags that read without words",
		"home video: casual and unplanned, someone enjoying the moment",
		"adventure: a goal ahead and momentum toward it",
		"wonder: something marvelous met with open delight",
		"sports broadcast: the decisive moment and the reaction to it",
		"mystery: a clue noticed, and a look that says it matters",
	}
	// Speeches are how a clip's spoken line is used, each with a form for someone alone.
	Speeches = []string{
		"a question and its answer between two people in view; someone alone asks it of an animal, a thing in their hands or themselves, under their breath",
		"an off-hand remark made while busy with something else",
		"a single line that caps the action as its button",
		"a muttered aside to themselves at the moment something goes right or wrong",
		"an instruction or a warning, and the reaction to it; someone alone gives it to an animal or to the thing they are working on",
		"an interrupted line, cut short by what happens",
		"a misunderstanding: the reply answers a different question; someone alone misreads what is in front of them, aloud",
		"one line sung or hummed along to the moment",
		"a whispered line shared between two people in view; someone alone whispers it to themselves or to an animal",
		"a greeting or a goodbye that changes the mood",
		"a line said into a phone, radio or intercom that is in view, with no reply heard",
		"a reaction in sound only: a gasp, a laugh, a groan or a cheer, without words",
	}
)

// LongSeconds is the length from which a clip is a scene of several beats, made by a model that
// continues a clip past its usual longest.
const LongSeconds = 15
