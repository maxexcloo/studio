package motion

import "strings"

// The film craft a clip's plan draws from, so a writer left to itself doesn't tell every clip the
// same way with the same push-in. A plan is balanced against the latest clips, so a value's words
// stay as they are once used: add or remove whole values.
var (
	// ImageStories are physical progressions that fit a short clip opening on an image.
	ImageStories = []string{
		"setup, turn, payoff: an action is already under way, one thing knocks it off course, and they wrestle it to a visible result",
		"reveal: something is pulled open, knocked aside or driven past, and what it uncovers changes what they do next",
		"interruption: something crashes or bursts in on what is under way, and whoever is there jumps to deal with it",
		"arrival: someone or something comes into the place and changes what was going on",
		"departure: they take what they came for and go, and what they leave behind is still moving as they do",
		"discovery: something hidden is dug out, unwrapped or opened up, and they put it to use",
		"gamble: they throw themselves into a risky move, and it pays off or goes wrong in full view",
		"transformation: someone or something visibly changes state through a physical cause in the scene",
		"wind-up and release: something is stretched, stacked, swung or filled further and further, then it lets go",
		"exchange: something is tossed, snatched or handed over between two in the scene, and whoever ends up with it runs with it",
		"ritual: a practiced task done with sure hands, each move setting up the next, through to its finish",
		"aftermath: it opens just as something has crashed, spilled or burst, and they scramble to deal with it before it gets worse",
		"callback: the opening action comes round again, bigger, and this time it ends differently",
		"reaction: something flies, falls or charges into the frame, and they dodge, catch or grab it",
		"pursuit: one chases or hurries after another, or after a thing getting away, and the gap closes or opens",
		"chain reaction: one small accident sets off the next, each through a physical cause, until the last lands",
		"contest: two sides, or one and a stubborn thing, strain against each other until one visibly wins",
		"rescue: someone or something is about to fall, spill or be lost, and is saved with a lunge",
		"prank: a small trick is set, springs, and whoever it was meant for gets even or gives in",
		"race against time: something is running out, closing or getting away, and they beat it or just miss",
		"approach: two in the scene, or one and a thing, draw closer by degrees until they meet",
		"tending: a person, an animal or a thing is looked after with care, and answers to it",
		"response: one small change in the place is noticed, and someone goes to it and answers it",
	}
	// Stories are shapes a clip can hold, adding longer or text-to-video arcs beyond ImageStories.
	Stories = append(append([]string(nil), ImageStories...),
		"reversal: whoever has the upper hand loses it in one move",
		"escalation: the same action gets bigger, faster and messier with each beat until something gives",
	)
	// Cameras are a clip's lead camera move and what motivates it.
	Cameras = []string{
		lockedOff,
		"a lateral slide that keeps pace with the action, foreground objects whipping past",
		"a pull back from the action that reveals what it has set off all around",
		"a push in on hands or a body at work as the action comes to its peak",
		"a truck alongside the action, with the background sliding past",
		"a pedestal move that rises or drops with whoever climbs, jumps or ducks",
		"a crane up that follows the action as it spreads across the place",
		"a pan that follows the action from one thing to the next",
		"a tilt that follows something falling, climbing or thrown",
		"a handheld camera close to the action",
		"a gliding Steadicam follow from behind, through the space",
		"a leading track, retreating ahead of whoever moves so the face stays in view",
		"an arc partway around the action at its high point",
		"a rack focus from an action in the foreground to what it sets off in the background",
		"a brisk push in that locks onto whoever springs to deal with it",
		"a low, close tracking shot at the level of feet, hands or wheels",
		"a whip pan to a surprise",
		"a crash zoom as punctuation",
		"a point-of-view shot through someone's eyes",
		"a follow at a run close behind someone",
		"a fast circle around the action as it peaks",
		"a drop from high above down to the action",
		"a start on busy hands or feet that swings up to show what they are doing",
		"a camera that lets someone pass close to the lens and turns with them",
		"a camera that travels with a thrown or falling thing",
		"a gentle push in, closer as a small action unfolds",
	}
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
		"candid: unguarded, caught mid-task, nobody performing",
		"tense: quick hands, brisk guarded moves, a close call that has to be dealt with now",
		"intimate: close and physical, small sure touches, looks held and returned",
		"kinetic: brisk momentum, physical weight, decisive follow-through",
		"wry: dry humor played out in actions, without winking or mugging",
		"elemental: wind, water, light or weather shoving at people and things, and everyone pushing back",
		"playful: quick, teasing, a game nobody has to name",
		"suspenseful: trouble closing in fast, every move only just ahead of it",
		"triumphant: effort pays off, big gestures, breath let go",
		"chaotic: too much at once, hands full, everything needing saving",
		"romantic: drawn together, pulling close, swaying, laughing",
		"eerie: something in an ordinary place moves when it shouldn't, and people act on it",
		"serene: unforced and quiet, breath, breeze and water moving as much as anyone",
		"tender: careful hands, low voices, someone looked after",
	}
	// Speeches are uses of spoken dialogue between people visibly in frame (or into a phone clearly in
	// view), never solo self-talk.
	Speeches = []string{
		"a question and its brief answer between two people visibly in frame, thrown back and forth while they work",
		"an off-hand remark made to someone else in frame while busy with something else",
		"a single understated line between two people in frame that caps the action",
		"a brief instruction or warning between two people in frame, and the physical response to it",
		"an interrupted line between two people in frame, cut short by what happens",
		"an urgent whispered line between two people visibly in frame that sends them both moving",
		"a dare and its answer between two people in frame",
		"a bad excuse one person in frame gives another who isn't fooled",
		"a disagreement between two people in frame over something in the scene",
		"a joke one person in frame tells another, which lands or falls flat",
		"news one person in frame gives another that changes the moment",
		"two people in frame talking over a problem in their hands",
		"a line spoken into a phone, radio or intercom that is clearly in view, with no reply heard",
	}
)

const lockedOff = "a locked-off camera, with the action playing out within the frame"

// LensFits reports whether camera and lens are physically compatible on text-to-video.
func LensFits(camera, lens string) bool {
	c, l := strings.ToLower(camera), strings.ToLower(lens)
	if strings.Contains(l, "telephoto") && (strings.Contains(c, "close") || strings.Contains(c, "fast circle") || strings.Contains(c, "handheld") || strings.Contains(c, "point-of-view") || strings.Contains(c, "steadicam")) {
		return false
	}
	if strings.Contains(l, "macro") && (strings.Contains(c, "crane") || strings.Contains(c, "pull back") || strings.Contains(c, "steadicam") || strings.Contains(c, "whip pan") || strings.Contains(c, "at a run") || strings.Contains(c, "from high above")) {
		return false
	}
	if strings.Contains(l, "low to the ground") && (strings.Contains(c, "crane") || strings.Contains(c, "from high above")) {
		return false
	}
	return true
}

// LongSeconds is the length from which a clip is a scene of several beats, made by a model that
// continues a clip past its usual longest.
const LongSeconds = 15
