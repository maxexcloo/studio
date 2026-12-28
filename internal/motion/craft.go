package motion

import "strings"

// The film craft a clip's plan draws from, so a writer left to itself doesn't tell every clip the
// same way with the same push-in. A plan is balanced against the latest clips, so a value's words
// stay as they are once used: add or remove whole values.
var (
	// ImageStories are physical progressions that fit a short clip opening on an image.
	ImageStories = []string{
		"setup, turn, payoff: a normal moment is under way, one thing changes it, and the result is seen",
		"reveal: a move of the camera or of someone in the scene uncovers what changes the meaning of what came before",
		"interruption: something under way is cut short by something arriving, and whoever is there reacts",
		"arrival: someone or something comes into the place and takes it in",
		"departure: a last gesture, then leaving the place or the frame",
		"discovery: something is found or noticed, examined, and reacted to",
		"decision: a hesitation between two things, then committing to one",
		"transformation: someone or something visibly changes state through a physical cause in the scene",
		"anticipation and release: tension winds up toward one event, then the event lands",
		"exchange: something passes between two in the scene, and how they stand with each other shifts",
		"ritual: a practiced task carried through to its finish",
		"aftermath: it opens on a consequence, and the reaction shows what caused it",
		"callback: the last image echoes the first with one difference",
		"reaction: an event outside the frame is told through a face and body",
		"pursuit: one chases or hurries after another, or after a thing getting away, and the gap closes or opens",
		"chain reaction: one small accident sets off the next, each through a physical cause, until the last lands",
		"contest: two sides, or one and a stubborn thing, strain against each other until one visibly wins",
		"rescue: someone or something is about to fall, spill or be lost, and is saved with a lunge",
		"prank: a small trick is set, springs, and whoever it was meant for gets even or gives in",
		"race against time: something is running out, closing or getting away, and they beat it or just miss",
	}
	// Stories are shapes a clip can hold, adding longer or text-to-video arcs beyond ImageStories.
	Stories = append(append([]string(nil), ImageStories...),
		"reversal: whoever has the upper hand loses it in one move",
		"near miss: a mishap almost happens and is saved at the last instant",
		"escalation: the same action builds cleanly across beats",
	)
	// ImageCameras are camera moves a clip opening on a picture can make from its framing.
	ImageCameras = []string{
		lockedOff,
		"a steady lateral slide past foreground objects",
		"a pull back that reveals the surroundings",
		"a push in, as attention or realization rises",
		"a truck alongside the action, with the background sliding past",
		"a pedestal move rising or sinking past something in the foreground",
		"a crane up that reveals the scale of the place",
		"a pan that follows the action or joins two things",
		"a tilt that travels from a detail to a face, or up the height of something",
		"a handheld camera close to the action",
		"a gliding Steadicam follow from behind, through the space",
		"a leading track, retreating ahead of whoever moves so the face stays in view",
		"an arc partway around the high point of the moment",
		"a rack focus that moves attention between the foreground and the background",
		"a brisk push in that locks onto the reaction",
		"a low, close tracking shot at the level of feet, hands or wheels",
		"a whip pan to a surprise",
		"a crash zoom as punctuation",
		"a point-of-view shot through someone's eyes",
		"a follow at a run close behind someone",
		"a fast circle around the action as it peaks",
		"a drop from high above down to the action",
		"a start on one detail that swings up to the face",
		"a camera that lets someone pass close to the lens and turns with them",
		"a camera that travels with a thrown or falling thing",
	}
	// Cameras are a clip's lead camera move and what motivates it, adding moves suited to text-to-video.
	Cameras = append(append([]string(nil), ImageCameras...),
		"a descending aerial move that finds the action",
	)
	// Lenses are the optics a text-to-video clip is seen through (image-to-video keeps frame 1's lens).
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
	// Tones are film registers for performance, pacing and sound.
	Tones = []string{
		"observational: unguarded, caught in passing, nobody performing",
		"tense: alert posture, brisk guarded motion, something unresolved",
		"intimate: close physical presence, natural real-time movement, steady attention",
		"kinetic: brisk momentum, physical weight, decisive follow-through",
		"wry: dry, understated humor without winking or mugging",
		"atmospheric: weather, light, or environment sharing the frame with the subject",
		"playful: quick, teasing, a game nobody has to name",
		"suspenseful: something is coming, and everyone in frame can tell",
		"triumphant: effort pays off, big gestures, breath let go",
		"chaotic: too much at once, hands full, everything needing saving",
		"romantic: drawn to one another, glances held and returned, close voices",
		"eerie: something in an ordinary place behaves a little wrong",
	}
	// Speeches are uses of spoken dialogue between people visibly in frame (or into a phone clearly in
	// view), never solo self-talk.
	Speeches = []string{
		"a question and its brief answer between two people visibly in frame",
		"an off-hand remark made to someone else in frame while busy with something else",
		"a single understated line between two people in frame that caps the action",
		"a brief instruction or warning between two people in frame, and the physical response to it",
		"an interrupted line between two people in frame, cut short by what happens",
		"a whispered line shared between two people visibly in frame",
		"a dare and its answer between two people in frame",
		"a bad excuse one person in frame gives another who isn't fooled",
		"a disagreement between two people in frame over something in the scene",
		"a joke one person in frame tells another, which lands or falls flat",
		"news one person in frame gives another that changes the moment",
		"two people in frame talking over a problem in their hands",
		"a line spoken into a phone, radio or intercom that is clearly in view, with no reply heard",
	}
)

const lockedOff = "a locked-off static camera that lets the performance fill the frame"

// LensFits reports whether camera and lens are physically compatible on text-to-video.
func LensFits(camera, lens string) bool {
	c, l := strings.ToLower(camera), strings.ToLower(lens)
	if strings.Contains(l, "telephoto") && (strings.Contains(c, "close") || strings.Contains(c, "fast circle") || strings.Contains(c, "handheld") || strings.Contains(c, "point-of-view") || strings.Contains(c, "steadicam")) {
		return false
	}
	if strings.Contains(l, "macro") && (strings.Contains(c, "crane") || strings.Contains(c, "aerial") || strings.Contains(c, "pull back") || strings.Contains(c, "steadicam") || strings.Contains(c, "whip pan") || strings.Contains(c, "at a run") || strings.Contains(c, "from high above")) {
		return false
	}
	if strings.Contains(l, "low to the ground") && (strings.Contains(c, "aerial") || strings.Contains(c, "crane") || strings.Contains(c, "from high above")) {
		return false
	}
	return true
}

// LongSeconds is the length from which a clip is a scene of several beats, made by a model that
// continues a clip past its usual longest.
const LongSeconds = 15
