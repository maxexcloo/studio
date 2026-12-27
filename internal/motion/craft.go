package motion

import "strings"

// The film craft a clip's plan draws from, so a writer left to itself doesn't tell every clip the
// same way with the same push-in. Dream balances each against its latest clips, so a value's words
// stay as they are once used.
var (
	// ImageStories are grounded physical progressions that fit a short clip opening on an image
	// without inventing extra people, props, or sitcom gags.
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
	}
	// Stories are shapes a clip can hold, adding longer or text-to-video arcs beyond ImageStories.
	Stories = append(append([]string(nil), ImageStories...),
		"pursuit: one chases or hurries after another, or after a thing getting away, and the gap closes or opens",
		"reversal: whoever has the upper hand loses it in one move",
		"near miss: a mishap almost happens and is saved at the last instant",
		"escalation: the same action builds cleanly across beats",
	)
	// ImageCameras are camera moves grounded enough for image-to-video without jarring lens jumps.
	ImageCameras = []string{
		"a locked-off static camera that lets the performance fill the frame",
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
	}
	// Cameras are a clip's lead camera move and what motivates it, adding moves suited to text-to-video.
	Cameras = append(append([]string(nil), ImageCameras...),
		"a whip pan to a surprise",
		"a crash zoom as punctuation",
		"a point-of-view shot through someone's eyes",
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
	// Tones are grounded film registers for performance, pacing and sound.
	Tones = []string{
		"observational: unguarded, caught in passing, nobody performing",
		"grounded drama: understated expression, clear physical intent, natural room tone",
		"tense: alert posture, brisk guarded motion, something unresolved",
		"intimate: close physical presence, natural real-time movement, steady attention",
		"kinetic: brisk momentum, physical weight, decisive follow-through",
		"wry: dry, understated humor without winking or mugging",
		"atmospheric: weather, light, or environment sharing the frame with the subject",
		"matter-of-fact: practical, everyday task carried out cleanly",
	}
	// Speeches are grounded uses of spoken dialogue between people visibly in frame (or into a phone
	// clearly in view), never solo self-talk.
	Speeches = []string{
		"a question and its brief answer between two people visibly in frame",
		"an off-hand remark made to someone else in frame while busy with something else",
		"a single understated line between two people in frame that caps the action",
		"a brief instruction or warning between two people in frame, and the physical response to it",
		"an interrupted line between two people in frame, cut short by what happens",
		"a whispered line shared between two people visibly in frame",
		"a brief greeting or goodbye between two people in frame that shifts the moment",
		"a line spoken into a phone, radio or intercom that is clearly in view, with no reply heard",
	}
)

// LensFits reports whether camera and lens are physically compatible on text-to-video.
func LensFits(camera, lens string) bool {
	c, l := strings.ToLower(camera), strings.ToLower(lens)
	if strings.Contains(l, "telephoto") && (strings.Contains(c, "close") || strings.Contains(c, "handheld") || strings.Contains(c, "point-of-view") || strings.Contains(c, "steadicam")) {
		return false
	}
	if strings.Contains(l, "macro") && (strings.Contains(c, "crane") || strings.Contains(c, "aerial") || strings.Contains(c, "pull back") || strings.Contains(c, "steadicam") || strings.Contains(c, "whip pan")) {
		return false
	}
	if strings.Contains(l, "low to the ground") && (strings.Contains(c, "aerial") || strings.Contains(c, "crane")) {
		return false
	}
	return true
}

// LongSeconds is the length from which a clip is a scene of several beats, made by a model that
// continues a clip past its usual longest.
const LongSeconds = 15
