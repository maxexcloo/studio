// Package motion writes a video model's motion prompt: one simple story, shot like a
// film, in the model's own format. Chat's Animate and Dream's clips share it.
package motion

import (
	"cmp"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/h3"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/wording"
)

// Natural keeps a clip's movement believable and its picture alive from its first frame to its last, as
// quiet or as wild as the scene, for every writer of a video prompt. The faults it names are the
// writer's to avoid, not the prompt's to list.
const Natural = `Unless the theme or request asks otherwise, keep every video's movement physically real. Anyone walking or running takes smooth, grounded, alternating strides, each foot landing heel to toe and staying planted as the weight shifts onto it, in continuous contact with the ground at a walk: never double steps, sliding feet, hops or a bouncy, elastic gait; animals keep their own natural gait. Give each beat one clear, achievable path, without abrupt turns, quick reversals or competing limb actions, and match the camera's speed to the subject's rather than stacking pans and zooms on it. Hands, fingers, limbs, clothing, held props and where things stand stay consistent, with nothing morphing, duplicating or vanishing. The picture lives from its first frame to its last, never a freeze that starts late or stops early: someone who holds still, waits or comes to rest still breathes, and the scene around them goes on. How much moves is the scene's to say, and so is a pause, a quiet opening or a calm end. Word all this in the prompt as the movement seen, never as a list of faults to avoid.`

// Speaking says when someone speaks in a clip whose model has sound, for whoever decides what happens in it.
// It leaves the answer to the scene: neither who is there nor how many decides it, and silence is as good.
const Speaking = `The clip has sound, so what someone says can be what the moment turns on. Anyone there may say it, a person on their own included, where this moment gives them a reason to say it aloud. Judge that by the scene alone: where words would only tell what is already seen, or fill a moment that is better without them, nobody speaks, and that is just as good a clip.`

// Sound is what whoever names a clip's idea is told of its sound, where nothing they were asked settles who
// speaks.
func Sound(audio bool) string {
	if !audio {
		return "The clip has no sound, so nobody speaks."
	}
	return Speaking + " Give the words themselves in the idea."
}

// Brief is what the motion writer knows of a clip.
type Brief struct {
	// Model names the video model to the writer, and Prompting is what its Library guide says of its
	// prompts' format and its cuts.
	Model     string
	Prompting models.Prompting
	// Audio is a model that makes sound and speech with the picture.
	Audio bool
	// Seconds is the clip's length, 0 when unknown.
	Seconds float64
	// Theme decides what happens; Modifiers fold into it, Context adds session or user direction,
	// and Guides are the model's prompting guides.
	Theme, Context    string
	Modifiers, Guides []string
	// Directed is a Theme that is the person's own instruction or a chosen idea, whose events are
	// the clip's beats.
	Directed bool
	// Seeing is true when the opening image itself is attached to the request, and SeeingEnd when the
	// closing one is too, after it.
	Seeing, SeeingEnd bool
	// Opening is the picture the clip starts from: an image, or a clip it continues from its last
	// frame; Closing is the picture it ends on, if any. Without an opening picture the model
	// receives only the prompt, and Scene is what the clip opens on.
	Opening, Closing *items.Media
	Scene            string
	// Decided are the parts the theme, the person's words and the modifiers settle, which an idea
	// leaves alone; Talk is a theme or modifier about people speaking, which may bring in someone to
	// speak with.
	Decided Parts
	Talk    bool
	// ManyShots is a clip whose prompt may cut as often as its length holds, as one being rewritten
	// that already does.
	ManyShots bool
	// Concept is the idea chosen for the clip (package ideas): what happens in it and how the camera
	// follows. "" where the request says what happens, or the clip is rewritten as it is.
	Concept string
	// Fresh is a new clip, not one rewritten or continued as it is, so it may cut where its model
	// holds people and places across a cut (Cuts).
	Fresh bool
	// Explicit lets the clip be as sensual or explicit as the theme or request for an account with
	// Uncensored Models.
	Explicit bool
	// Taste carries the person's taste steering lines (likes, preferences and dislikes), and Never is
	// what their taste never includes.
	Taste, Never []string
	// LoRAs are descriptions and prompting guides of LoRAs already loaded on this clip.
	LoRAs []string
	// LeadLoRAs are the IDs of the loaded LoRAs whose purpose decides what happens.
	LeadLoRAs []string
	// ChatLed says Context holds a conversation that decides what happens.
	ChatLed bool
	// Recent are what the person's latest clips show, which this one keeps apart from.
	Recent []string
	// Strengths are what the Library says the model does best, and Approach how to treat it this time.
	Strengths, Approach string
	// OfferedLoRAs are candidate LoRAs ("id (details and prompting guide)") the writer may load up
	// to two of only where they genuinely fit the opening picture/scene and motion.
	OfferedLoRAs []string
}

// clipSeconds is the clip length the writer plans for, a typical one when the model's is unknown.
func (b Brief) clipSeconds() float64 { return cmp.Or(b.Seconds, 5) }

// Shots is how many shots a clip of seconds holds, each at least about 2.5 seconds, and a long
// clip's about 5.
func Shots(seconds float64) int {
	if seconds >= LongSeconds {
		return min(8, int(seconds/5))
	}
	return max(1, min(4, int(seconds/2.5)))
}

// Words is how long a motion prompt for a clip of seconds runs, unless its guide says; a
// sectioned timeline runs longer than a paragraph.
func Words(seconds float64, sectioned bool) int {
	if sectioned && seconds >= LongSeconds {
		return min(450, int(80+14*seconds))
	}
	if sectioned {
		return min(200, int(60+12*seconds))
	}
	return min(160, int(35+10*seconds))
}

// Speech is the most words a clip of seconds can speak and still leave room for action.
func Speech(seconds float64) int { return max(4, int(2*seconds)) }

// LongSeconds is the length from which a clip is a scene of several beats, made by a model that
// continues a clip past its usual longest.
const LongSeconds = 15

var (
	cutAsk     = regexp.MustCompile(`(?i)\b(cuts?|multi-shot|multiple shots|several shots|two shots|three shots)\b`)
	oneTakeAsk = regexp.MustCompile(`(?i)\b(one continuous (?:shot|take)|no (?:\w+ )?cuts?|without cuts?|single[- ]take|unbroken (?:shot|take))\b`)
	proseCut   = regexp.MustCompile(`(?i)\b(cuts? to (?:a |an |the )?|hard cut|jump cut)\b`)
	// facingAsk is a request for someone to face, show or perform to the viewer, and tellingAsk for
	// someone to speak to them, which faces them too.
	facingAsk  = regexp.MustCompile(`(?i)\b(?:(?:show|present|danc|perform|sing|wav|look|gaz|star|smil|wink|pos|play|turn)\w*\b[^.;\n]{0,60}\b(?:to|at|into|toward|for) (?:the |their )?(?:camera|viewers?|lens)|fac(?:e|es|ing) (?:the )?(?:camera|viewers?|lens)|show\w* (?:the )?viewers?)\b`)
	tellingAsk = regexp.MustCompile(`(?i)\b(?:vlog\w*|piece to camera|interview\w*|(?:talk|speak|say|tell|address|explain|chat)\w*\b[^.;\n]{0,60}\b(?:to|at|into) (?:the |their )?(?:camera|viewers?|lens)|(?:tell|address|greet|ask)\w* (?:the )?viewers?)\b`)
	// backTurned is a phrase about someone's back to the camera, which is neither.
	backTurned = regexp.MustCompile(`(?i)\bbacks?\s+(?:\w+\s+)?(?:to|toward|on) (?:the |their )?(?:camera|viewers?|lens)\b`)
	// impossibleAsk is a clear request for what cannot happen, which lifts the rule that nothing
	// impossible does; "magic hour" and a storm that transforms a street are neither.
	impossibleAsk = regexp.MustCompile(`(?i)\b(?:stop[- ]motion|(?:objects?|things?|toys?|dolls?|statues?|paintings?|drawings?|posters?|furniture|food|props?)\b[^.;\n]{0,40}\bcom(?:e|es|ing) (?:alive|to life)|minds? of (?:its|their) own|dolly[- ]zoom|morph\w*|levitat\w*)\b`)
	offscreenRef  = regexp.MustCompile(`(?i)\b(off[- ]?(?:screen|frame) voice|voice (?:from )?off[- ]?(?:screen|frame)|from off[- ]?(?:screen|frame)[^.,;]{0,25}voice|second voice (?:answers|replies))\b`)
	// clauseBreak ends a clause; listed joins one named thing to the next.
	clauseBreak = regexp.MustCompile(`(?i)[.,;:!?\n]|\b(?:and|but|then)\b`)
	listed      = regexp.MustCompile(`(?i)^[\s,]*(?:(?:or|and|nor)\s+)?$`)
	ruledOut    = regexp.MustCompile(`(?i)\b(?:no|not|never|avoid(?:s|ing)?|without|\w+n['’]t|instead of|rather than|skip|free of|zero|nothing|remove)\b`)
	// ruledOutAfter follows a phrase it rules out ("slow motion is not wanted"), and orListed ends a
	// list that shares the refusal its sentence opened with ("no cuts, music or slow motion").
	ruledOutAfter = regexp.MustCompile(`(?i)^\s*(?::\s*(?:no|none|off|never)\b|(?:is|are|was|should|must|may|can)?\s*(?:never|not|unwanted|banned|forbidden)\b|(?:is|are|should|must|do|does)n['’]t (?:wanted|allowed|used?|be)\b)`)
	orListed      = regexp.MustCompile(`(?i)^\s*(?:[\w-]+\s+){0,3}(?:or|nor)\s+(?:any\s+)?$`)
	sentenceBreak = regexp.MustCompile(`[.;:!?\n]`)
	h3SaysTag     = regexp.MustCompile(`(?i)\bsays:\s*<d>`)
	h3ValidTag    = regexp.MustCompile(`(?i)\(S\d+(?:,S\d+)*\)\s*says:\s*<d>`)
	h3Speaker     = regexp.MustCompile(`\(S\d+(?:,S\d+)*\)`)
	h3DoubleSays  = regexp.MustCompile(`(?i)\bsays\b[^.<\n]{1,60}\(S\d+(?:,S\d+)*\)\s*says:\s*<d>`)
)

func wantsCut(theme string) bool {
	return !oneTakeAsk.MatchString(theme) && cutAsk.MatchString(theme)
}

// shots is the most shots the clip may hold: one where the request asks for one take or it ends on a
// picture, and as many as fit where it asks for cuts. Otherwise a clip that opens on a picture stays
// one take, so nobody's look drifts across a cut nobody asked for, unless it is new and its model
// holds people across one: then it may cut once, and a long one as its scene needs. A new clip from
// words alone may cut once from cutSeconds on.
func (b Brief) shots() int {
	asks := append([]string{b.Theme}, b.Modifiers...)
	if slices.ContainsFunc(asks, oneTakeAsk.MatchString) || b.Closing != nil {
		return 1
	}
	seconds := b.clipSeconds()
	shots := Shots(seconds)
	switch {
	case b.ManyShots || slices.ContainsFunc(asks, wantsCut):
		return shots
	case b.Opening != nil && !(b.Fresh && Cuts(b.Prompting, seconds)):
		return 1
	case b.Fresh && seconds < cutSeconds:
		return 1
	case b.Fresh && seconds < LongSeconds:
		return min(shots, 2)
	}
	return shots
}

// mayCut reports whether the clip's cut is its writer's to use or leave, as nothing asked for one.
func (b Brief) mayCut() bool {
	return b.Fresh && !b.ManyShots && b.clipSeconds() < LongSeconds && !slices.ContainsFunc(append([]string{b.Theme}, b.Modifiers...), wantsCut)
}

// guide is the model's guide for this clip, as the Library has it.
func (b Brief) guide() string {
	return prompts.GuideIn(b.Model, b.Guides, prompts.GuideRun{Kind: "video", Opens: b.Opening != nil, Ends: b.Closing != nil})
}

// chatLed reports whether the context's conversation decides what happens: nothing asked for the clip
// itself or made to be shown in it does.
func (b Brief) chatLed() bool {
	return b.ChatLed && strings.TrimSpace(b.Context) != "" && !b.Decided.Events && len(b.LeadLoRAs) == 0
}

// opening is what the clip opens on, as its writer is told of it.
func (b Brief) opening() string {
	if b.Opening == nil {
		return "the opening scene"
	}
	return "the opening image"
}

// Instruction assembles the motion writer's system prompt.
func (b Brief) Instruction() string {
	var parts []string
	add := func(text string) { parts = append(parts, text) }
	seconds := b.clipSeconds()
	length := strconv.FormatFloat(seconds, 'f', -1, 64)
	sectioned := Structured(b.Prompting)
	opening := b.opening()
	switch {
	case b.Opening == nil:
		add("You direct a short video clip for the video model " + b.Model + ". It receives only your prompt, with no image, so the prompt sets up the opening scene below in full (who is there, the place, the light and the style) before anything moves. Write that prompt.")
		add("The opening scene below is where the clip begins. Keep everything it establishes; everything that happens grows out of it.")
	case b.Closing != nil:
		add("You direct a short video clip for the video model " + b.Model + ". It receives the opening image as the clip's first frame, the closing image as its last frame and your prompt, nothing else. Write that prompt.")
		add("The clip travels from the opening image to the closing image: make whatever differs between them happen on screen as one natural, continuous action paced across the whole clip, reaching the closing image exactly at the final frame, never arriving early.")
	default:
		add("You direct a short video clip for the video model " + b.Model + ". It receives the opening image as the clip's first frame and your prompt, nothing else. Write that prompt.")
	}
	if b.Opening != nil {
		item := *b.Opening
		if item.Kind == "video" {
			add("This continues an existing clip from its final frame (the opening image). The clip so far was made from the source prompt below—do not replay, repeat, or echo its action, pose, or framing. Advance directly from that last frame into the next new beat or plain consequence with a fresh camera behavior.")
		}
		switch {
		case b.Seeing:
			add("The opening image is attached as the clip's first frame. Start directly from what you actually see in it—who or what is present, their build, proportions and silhouette, pose, expression, clothing, props within reach, the setting, light, shot size, angle, and visual style—using the caption, tags, notes and source prompt below only as extra context.")
			if b.SeeingEnd {
				add("The closing image is attached after it, as the clip's last frame: what you see in it is where everyone and everything ends up.")
			}
		case strings.TrimSpace(item.Caption) != "":
			add("You can't see the image, but its caption, tags and source prompt below say what it shows. First pick out who and what is in it, the setting, the props within reach, the light, the shot size and angle, and the style (photographic, 3D, anime, painting). Everything that happens grows out of those.")
		case strings.TrimSpace(item.Prompt) != "":
			add("You can't see the image, but its source prompt below says what it shows. First pick out who and what is in it, the setting, the props within reach, the light, the framing and the style. Everything that happens grows out of those.")
		default:
			add("You can't see the image: use only what its title and notes below establish.")
		}
	}
	if b.Opening != nil {
		add("The clip's first frame is the opening image itself, so the prompt opens on exactly that: its own distance, angle and framing, everyone where they are and as they are, and nobody and nothing it doesn't show. The camera and the people move on from there, and whoever or whatever else the clip needs comes in or comes about after. A prompt that opens on any other view or moment makes the model cut away from the image at once.")
	}
	guided := len(b.Guides) > 0
	asksTelling := b.asksViewer(tellingAsk)
	telling, viewer := asksTelling && !b.Decided.Silent, asksTelling || b.asksViewer(facingAsk)
	add("Name each person, animal or object by its visible features, in the same few words each time, never as \"the subject\". " + prompts.Footage)
	possible := "Let nothing impossible happen: no morphing, and nothing appearing from nowhere."
	if len(b.requested(impossibleAsk)) > 0 {
		possible = "Where the theme asks for something that could not happen, show it happening in full view; let nothing else impossible happen."
	}
	add("Keep everyone's identity, face, build, proportions and outfit, the place, the style and the light as " + opening + " has them, unless the theme or request changes them, and name any distinctive build once so it holds through the motion. " + possible + " Show one readable action at a time, and add no on-screen text the scene lacks.")
	if b.Opening != nil {
		mood := "Match the opening image's mood and energy in how people move, look and speak, as calm or as wild as it is, unless the theme, a modifier or the request asks otherwise."
		if !viewer {
			mood += " Eyes stay on what they are doing or whom they are with, not on the camera"
			if b.Concept != "" {
				mood += " unless the idea has them turn or speak to the viewer"
			}
			mood += "."
		}
		add(mood)
	}
	add("Build " + b.beats(seconds) + " that grow out of " + opening + ". Each leads to the next, and the last leaves things visibly further on. Use what is in view or belongs to this place, and let the theme and " + opening + " decide how big each beat is: it may be as small as a look or a shift of weight that changes something, or as large as a leap, as long as a viewer could see it happen and name it. A camera move alone is not a beat. Whoever comes in is an adult or an animal who belongs there, and is seen arriving.")
	add("Keep whoever is in frame naturally alive throughout, with glances, held looks and quiet moments where they suit the scene, and stillness where the theme, the request or the scene itself calls for it.")
	add(Natural + " Behind the action, whatever else is there goes on as it would in this place.")
	if b.Concept != "" {
		add("This is the idea chosen for the clip, as data; make it what happens, every event of it, with " + opening + "'s own people, place and props, and play it in the mood it has. Where it takes someone or something to be there from the start that isn't, have the same thing happen with who and what is; whoever it has come in comes in. The theme, a modifier or the request wins where they differ:\n" + b.Concept)
	}
	if b.chatLed() {
		add("The conversation in the context below leads this clip: make what happens the next logical moment of it, from " + opening + " on. Where the person said what should happen next, that is what happens; leave out anything they said about another picture.")
	}
	shots := b.shots()
	if seconds >= LongSeconds {
		least, most := Beats(seconds)
		add(fmt.Sprintf("This is a long clip, a whole scene rather than a moment: give it %d to %d beats that build on one another, about one every 3 to 5 seconds, each a new visible event rather than more of the last. It is made in stretches, so name each person's look, the place and the light again in the same words after each cut, and keep each spoken line inside one shot.", least, most))
	}
	switch {
	case shots == 1:
		add(fmt.Sprintf("The clip lasts %s seconds: one continuous take.", length))
	case seconds >= LongSeconds:
		add(fmt.Sprintf("The clip lasts %s seconds: structure it across %d to %d distinct sequential shots (at most %d shots) that advance through the scene's beats—never one static continuous take and never repeating the same action. The first shot opens on %s exactly as it is, every shot lasts at least 3 seconds and advances to the next clear beat or development.", length, max(2, shots-2), shots, shots, opening))
	case b.mayCut():
		add(fmt.Sprintf("The clip lasts %s seconds. It may cut once to a new angle on the same action, on a movement or a line, where that shows a reaction or a detail the first shot can't; one continuous take is fine too. The first shot opens on %s exactly as it is, and each shot lasts at least 3 seconds.", length, opening))
	default:
		add(fmt.Sprintf("The clip lasts %s seconds: plan it as up to %d shots, using at least two unless the theme or request asks for one continuous take. The first shot opens on %s exactly as it is and lasts at least 2 seconds; every later shot lasts at least 2 seconds and shows, from where it is best seen, something of the same action the shot before couldn't. Cut on an action or a line.", length, shots, opening))
	}
	add("Everything moves at normal, real-time 1x speed, as gentle or as brisk as the scene and the request have it, and in slow motion only where the theme, a modifier or the request asks for that. What happens fills the clip.")
	add(b.camera(shots, guided))
	if b.Audio {
		words := "Where someone speaks, write lines of 3 to 10 words that only this person would say just then, never small talk"
		if b.Concept != "" {
			words = "Say the words the idea gives, as it gives them; where it only says that someone speaks, write them a line of 3 to 10 words that only they would say just then, never small talk"
		}
		facing := " and is not addressed to the camera"
		switch {
		case telling:
			facing = ""
		case b.Concept != "":
			facing += " unless the idea has it so"
		}
		music := " Leave out music unless the theme, a modifier or the request asks for it."
		add(fmt.Sprintf("This model makes sound and lip-synced speech with the picture. %s %s. Each line starts after the first second and ends before the last%s. Attribute each line to a visible speaker with a natural voice suited to the person and setting (naming an accent only when implied). Use at most two speakers and about %d spoken words total. Describe the room ambience and physical sounds of each action.%s", b.speechRule(telling), words, facing, Speech(seconds), music))
	} else {
		add("This model makes no sound: describe only what is seen, with no quoted dialogue, sound or music, and show anyone talking by their lips and gestures.")
	}
	if sectioned {
		firstFrame, shotOne := " Studio adds H3's first-frame line itself, so don't write it.", "a brief anchor to <Picture 1> in one short clause (style, who is there, and any distinctive build or silhouette traits that must stay consistent, in the form \"[Shot 1] {style}, {shot size} of {who or what} shown in <Picture 1>.\")—do not re-describe routine outfit, hair, room, or lighting details—then immediately describe the motion"
		if b.Opening == nil {
			firstFrame, shotOne = "", "the style and the opening composition in full (\"[Shot 1] {style}, {shot size} of {who or what, and where} ...\")"
		}
		if b.Closing != nil {
			shotOne += ", and end it on the composition <Picture 2> shows, the motion carrying into it right at the final frame"
		}
		later := "It is one shot, so write no later shot markers or cuts."
		if shots > 1 {
			later = fmt.Sprintf(`Begin each later shot with its number and its cut time in MM:SS.mmm, strictly increasing and inside the %s seconds: "[Shot 2] At %s, the camera cuts to {shot size} of {what it shows}".`, length, h3CutTime(seconds))
		}
		add(fmt.Sprintf(`Write in MiniMax H3's own format: the sections below in this order, each label followed by a colon and its text on the same line, with a blank line between them. Text in {braces} below stands for your own words; write no braces.%s
integrated_multimodal_description: the timeline, in the present tense. Begin with "[Shot 1]", %s. %s Write each camera move as a clear action (mentioning amplitude or speed only where it matters; "at slow speed" makes slow motion, so only where that is asked for). Only where someone speaks, mark each speaker with a stable ID right after the phrase that first introduces them and their voice, then exactly one "says:" and the words in <d> tags after a language tag: {who they are and their voice} (S1) says: <d>[{language}] {their words}.</d> The language is the one the words are in: English, unless the theme, a modifier, the request, the idea or the scene has them speak another. Inside <d> put only the language tag and the words, ending with one period, question mark or exclamation mark; keep the delivery outside.
overall_soundscape: one to four sentences of ambience, the sounds of the actions and non-verbal human sounds, without dialogue.
non_diegetic_music: N/A, unless the theme, a modifier or the request asks for music or a score; only then one to three sentences of its instruments, tempo and dynamics, without mood words.`, firstFrame, shotOne, later))
	} else {
		cuts := ""
		if shots > 1 {
			cuts = " Name each cut in the prose with the new shot's size and angle, and what it shows."
		}
		speech := ""
		if b.Audio {
			speech = " Put each spoken line in double quotes right after its speaker and voice and weave each sound in where it happens."
		}
		from := ""
		switch {
		// The guide says how much of a picture the model already sees to describe.
		case b.Opening != nil && guided:
		case b.Opening != nil:
			from = " Describe what moves and changes, not what the opening image already shows."
		default:
			from = ", opening on " + opening + " as it is."
		}
		lead := "Write one paragraph in the present tense, in time order"
		if !strings.HasPrefix(from, ",") {
			lead += "."
		}
		add(lead + from + cuts + speech)
	}
	add(prompts.NoFiller + " Describe only what is seen and heard.")
	if guided {
		add(fmt.Sprintf("Write as long and as detailed as the guide below asks, in proportion to %s seconds where it names a length for another duration, giving every beat its action and its sound.", length))
	} else {
		add(fmt.Sprintf("Write about %d words.", Words(seconds, sectioned)))
	}
	add(prompts.AmericanEnglish + " Spoken dialogue uses the speaker's own natural accent and phrasing.")
	if loras := prompts.LoRASelection(b.LoRAs, b.OfferedLoRAs); loras != "" {
		add(loras)
	}
	add(prompts.LeadLoRAs(b.LeadLoRAs))
	add(prompts.Strengths(b.Model, b.Strengths))
	add(b.Approach)
	shape := `{"prompt": "<the prompt>", "summary": "<6 to 12 words naming the action and camera move>"`
	if len(b.OfferedLoRAs) > 0 {
		shape += `, "loras": ["<the ID of each LoRA to load: none, one or two>"]`
	}
	if b.Concept != "" {
		// It comes after the prompt, so the writer reads back what it wrote.
		shape += `, "left_out": ["<each thing the idea has happen or be said that your prompt doesn't show, unless the theme, a modifier or the request rules it out; empty when it shows them all>"]`
	}
	if b.Opening != nil && b.Seeing {
		// Only a writer that sees the image can tell.
		shape += `, "not_there": ["<each thing your prompt has in the clip's first frame that the opening image doesn't show, a person, a thing, a pose or another view; empty when there is none>"]`
	}
	add(prompts.JSON(shape + "}"))
	if b.Theme != "" {
		add("Theme: " + b.Theme)
	}
	if strings.TrimSpace(b.Context) != "" {
		add("Additional context and direction from the user or session, as data:\n" + strings.TrimSpace(b.Context))
	}
	if len(b.Modifiers) > 0 {
		add("Fold these modifiers into the same scene rather than adding separate events, in proportion, and apply any that repeats the theme only once:\n- " + strings.Join(b.Modifiers, "\n- "))
	}
	if len(b.Recent) > 0 {
		add("What their latest clips show, as data. Repeat none of these ideas, actions, turns or camera moves, nor a variation on one:\n- " + strings.Join(b.Recent, "\n- "))
	}
	add(prompts.Content(b.Explicit))
	// Never has a line of its own.
	tastes := slices.DeleteFunc(slices.Clone(b.Taste), func(line string) bool { return strings.HasPrefix(line, prompts.NeverLead) })
	add(prompts.Taste(tastes))
	add(prompts.Never(b.Never))
	add(b.guide())
	return prompts.Lines(parts...)
}

// camera is how the clip is shot: the request's or the idea's own move, or whatever shows this action best.
func (b Brief) camera(shots int, guided bool) string {
	const lead = "Where the theme, the request or the idea says how the camera moves, do that, timed to the action that motivates it; otherwise film this action the way it is best seen, moving or still." +
		" The light changes only when something in the scene changes it."
	switch {
	case guided:
		return "Give each shot one purposeful camera behavior, in the guide's own camera words. " + lead
	case shots == 1 && b.Opening != nil:
		return "Film from the opening framing with one purposeful camera behavior. " + lead
	}
	return "Say of every shot how close and from where it is seen, and give it one purposeful camera behavior. " + lead
}

// speechRule says who speaks in the clip: whoever the theme or the request has speak, then whoever the idea
// does, and without one whoever the scene does (Speaking).
func (b Brief) speechRule(telling bool) string {
	const unseen = " Never add a voice from out of frame that the theme, the request or the idea doesn't have."
	switch {
	case b.Decided.Silent:
		return "Nobody speaks, as the request, theme or a modifier asks: carry the clip on performance and natural sound."
	case telling:
		return "Someone in frame speaks to the viewer or an interviewer in frame where the theme or request has them do so, and nobody speaks otherwise." + unseen
	case b.Talk:
		return "People speak, as the theme or a modifier asks. A person on their own speaks too, as the scene gives them reason to, and someone comes in to answer only where the theme needs two. With nobody in frame, let its animals or objects play it out without words." + unseen
	case b.Decided.Speech:
		return "Speech is as the theme, request or modifiers ask, and none where they rule it out." + unseen
	case b.Concept != "":
		return "The idea decides who speaks: whoever it has say something says it, a person on their own included, and where it has nobody speak, nobody does." + unseen
	}
	return Speaking + unseen
}

// Beats is the fewest and most events a clip of seconds shows clearly, about one every 2 to 3
// seconds, and in a long clip's scene every 3 to 5.
func Beats(seconds float64) (least, most int) {
	switch {
	case seconds >= LongSeconds:
		shots := Shots(seconds)
		return max(4, shots-2), max(5, shots)
	case seconds > 8:
		return 3, 4
	case seconds > 4:
		return 2, 3
	default:
		return 2, 2
	}
}

// beats is what the clip builds: the events its instruction names, or how many of its own.
func (b Brief) beats(seconds float64) string {
	least, most := Beats(seconds)
	switch {
	case b.Concept != "" && !b.Directed && seconds < LongSeconds:
		return fmt.Sprintf("the events of the idea chosen below, in its order and none left out, each a clear beat (up to %d connected physical beats where it names only one),", most)
	case b.Directed:
		return fmt.Sprintf("every event the person's instruction names, in its order and none left out, each a clear beat that sets off the next (up to %d connected physical beats where it names only one),", most)
	case seconds < 5 && len(b.Guides) > 0:
		return "as many connected physical beats as the guide gives a clip this short,"
	case least == most:
		return fmt.Sprintf("%d connected physical beats", least)
	}
	return fmt.Sprintf("%d to %d connected physical beats", least, most)
}

// h3CutTime is an example cut time for a clip of seconds, in H3's MM:SS.mmm: about two fifths in
// for a short clip, or one shot's pace for a long multi-beat clip.
func h3CutTime(seconds float64) string {
	at := max(2, math.Round(seconds*0.8)/2)
	if seconds >= LongSeconds {
		at = max(3, math.Round(seconds/float64(Shots(seconds))*2)/2)
	}
	return fmt.Sprintf("00:%06.3f", at)
}

// Source is what the writer knows of the clip's frames or opening scene, as data.
func (b Brief) Source() string {
	frame := func(item items.Media) map[string]any {
		out := map[string]any{"caption": item.Caption, "sourcePrompt": item.Prompt, "tags": item.Tags, "title": item.Title, "notes": item.Notes}
		if item.SetTitle != "" {
			out["setTitle"] = item.SetTitle
		}
		if item.SetNotes != "" {
			out["setNotes"] = item.SetNotes
		}
		// The composer's names a fault already repaired, which a clip mustn't bring back.
		if item.OriginDetail != "" && item.Origin != provenance.OriginComposer {
			out["originDetail"] = item.OriginDetail
		}
		return out
	}
	var source map[string]any
	switch {
	case b.Opening == nil:
		source = map[string]any{"openingScene": b.Scene}
	case b.Closing != nil:
		source = map[string]any{"opening": frame(*b.Opening), "closing": frame(*b.Closing)}
	default:
		source = frame(*b.Opening)
	}
	data, _ := json.Marshal(source)
	return sourceLead + string(data)
}

const sourceLead = "Source, as data: "

// Messages are the writer's instruction and what it is given.
func (b Brief) Messages() []radiance.ChatMessage {
	return []radiance.ChatMessage{{Role: "system", Content: b.Instruction()}, {Role: "user", Content: b.Source()}}
}

// Written is the motion writer's reply.
type Written struct {
	Summary string   `json:"summary,omitempty"`
	Prompt  string   `json:"prompt"`
	LoRAs   []string `json:"loras,omitempty"`
	// LeftOut is what the writer says of its own prompt: what the idea has happen that it doesn't show.
	LeftOut events `json:"left_out,omitempty"`
	// NotThere is what the writer says its prompt opens on that the opening picture doesn't show.
	NotThere events `json:"not_there,omitempty"`
	usable   bool
	// faulted is a prompt found to have more wrong with it than what it leaves out.
	faulted bool
}

// events are things that happen, read from whatever a writer answers with, as an answer about a prompt is
// no reason to lose the prompt: a string is one, and any other shape none.
type events []string

func (e *events) UnmarshalJSON(data []byte) error {
	*e = nil
	var answer any
	if json.Unmarshal(data, &answer) != nil {
		return nil
	}
	list, ok := answer.([]any)
	if !ok {
		list = []any{answer}
	}
	for _, one := range list {
		text, _ := one.(string)
		if text = strings.TrimSpace(text); text != "" && !strings.EqualFold(strings.Trim(text, ".()"), "none") {
			*e = append(*e, text)
		}
	}
	return nil
}

// Below reports whether an earlier try is the better one: nothing is wrong with it but what it leaves out
// of the idea, while the later one leaves out more or has another fault.
func (w Written) Below(earlier Written) bool {
	return !earlier.faulted && (w.faulted || len(earlier.LeftOut) < len(w.LeftOut))
}

// Fault adds a caller's own reason to ask again to problem, those Check found.
func (w *Written) Fault(problem, why string) string {
	w.faulted = true
	return strings.TrimSpace(problem + " " + why)
}

// Note says on the idea's step of Prompt History what a prompt used all the same leaves out of it, and
// what it opens on that its picture doesn't show.
func (w Written) Note(idea *provenance.PromptStep) {
	note := func(lead string, things events) {
		if len(things) > 0 {
			idea.Detail = strings.TrimPrefix(idea.Detail+" · "+wording.Line(lead+strings.Join(things, "; "), 200), " · ")
		}
	}
	note("The prompt leaves out of it: ", w.LeftOut)
	note("The prompt opens on what the picture doesn't show: ", w.NotThere)
}

// Usable reports whether Check found the prompt good enough to use, whatever it would rather have.
func (w Written) Usable() bool { return w.usable }

// Refuse makes the prompt unusable for a caller's own reason, which it returns.
func (w *Written) Refuse(problem string) string {
	w.usable = false
	return problem
}

// ActionPreview extracts the motion-bearing portion of a video prompt (skipping H3 headers,
// soundscape/music tails, and a static <Picture 1> opening description sentence when later
// sentences hold the actual action), so recent-clip memory shows actions rather than framing.
func ActionPreview(prompt string) string { return wording.Line(action(prompt), 220) }

// happened is what happens in a clip from its start to its end, for telling what a run of them has in
// common: a long one loses its middle, never how it turns out.
func happened(prompt string) string {
	const half = 300
	text := []rune(action(prompt))
	if len(text) <= 2*half {
		return string(text)
	}
	return strings.TrimSpace(string(text[:half])) + " … " + strings.TrimSpace(string(text[len(text)-half:]))
}

func action(prompt string) string {
	text := strings.TrimSpace(prompt)
	if text == "" {
		return ""
	}
	if i := strings.Index(text, h3.Soundscape); i >= 0 {
		text = text[:i]
	}
	hasPic := strings.Contains(text, "<Picture 1>")
	text = strings.Join(strings.Fields(h3.Descriptive(text)), " ")
	if hasPic {
		if idx := strings.Index(text, ". "); idx > 0 && idx+2 < len(text) {
			rest := strings.TrimSpace(text[idx+2:])
			if len(rest) >= 40 {
				text = rest
			}
		}
	}
	return text
}

// Check readies a written prompt for the video model (Finish), keeping an H3 prompt from its first
// section on, and says what to ask the writer for again, or "". The prompt is unusable when it is
// empty, holds what the person's taste never includes, or is an H3 prompt without a section or a
// picture it opens or ends on; anything else only makes it less good, so it is tidied and Usable.
func (b Brief) Check(w *Written) string {
	text := strings.TrimSpace(w.Prompt)
	var problems []string
	if b.Concept == "" {
		w.LeftOut = nil
	} else if len(w.LeftOut) > 0 {
		problems = append(problems, "By your own account your prompt leaves this out of the idea: "+strings.Join(w.LeftOut, "; ")+". Write it again so that this happens too, with who and what is there.")
	}
	if b.Opening == nil {
		w.NotThere = nil
	} else if len(w.NotThere) > 0 {
		problems = append(problems, "By your own account your prompt opens on what the opening image doesn't show: "+strings.Join(w.NotThere, "; ")+". Open on the image exactly as it is, and let that come in or come about after, or leave it out.")
	}
	if Structured(b.Prompting) {
		at := 0
		for _, label := range h3.Labels {
			i := strings.Index(text[at:], label)
			if i < 0 {
				return "Your prompt lacks H3's " + strings.TrimSuffix(label, ":") + " section; write the three sections in order and nothing before them."
			}
			if at == 0 {
				text = text[i:]
			} else {
				at += i
			}
			at += len(label)
		}
		description, rest, _ := strings.Cut(text, h3.Soundscape)
		if b.Opening != nil && !strings.Contains(description, "<Picture 1>") {
			return "Your integrated_multimodal_description never names <Picture 1>; open [Shot 1] on what <Picture 1> shows."
		}
		if b.Opening != nil && b.Closing != nil && !strings.Contains(description, "<Picture 2>") {
			return "Your integrated_multimodal_description never names <Picture 2>; end [Shot 1] on what <Picture 2> shows."
		}
		description = nameSpeaker(description)
		text = description + h3.Soundscape + rest
		if b.Opening != nil && b.shots() == 2 && strings.Contains(description, "[Shot 3]") {
			problems = append(problems, "Your prompt cuts more than once, but the clip may cut only once; write it as [Shot 1] and at most [Shot 2].")
		}
		if b.Opening != nil && b.shots() == 1 && strings.Contains(description, "[Shot 2]") {
			problems = append(problems, "Your prompt cuts to [Shot 2], but the clip is one continuous take; write it all as [Shot 1], without cuts.")
		}
		if b.Seconds >= LongSeconds && b.shots() > 1 && !strings.Contains(description, "[Shot 2]") {
			problems = append(problems, "This is a long clip and must progress across multiple sequential shots; add later [Shot 2], [Shot 3], ... cuts that advance the scene rather than one continuous take.")
		}
		if h3DoubleSays.MatchString(description) {
			problems = append(problems, `Your prompt repeats "says" around a speaker ID; write the speaker, voice, "(S1)", then a single "says: <d>[{language}] ...</d>".`)
		}
		if len(h3SaysTag.FindAllStringIndex(description, -1)) > len(h3ValidTag.FindAllStringIndex(description, -1)) {
			problems = append(problems, `Your prompt has "says: <d>" without a speaker ID immediately before it; mark each speaker as "(S1) says: <d>[{language}] ...</d>".`)
		}
	}
	if text = b.Finish(text); text == "" {
		return "Your reply had no prompt."
	}
	if unwanted := taste.Unwanted(text, b.Never); unwanted != "" {
		return unwanted
	}
	if b.Opening != nil && b.shots() == 1 && proseCut.MatchString(text) {
		problems = append(problems, "Your prompt introduces a camera cut, but this clip is one continuous take; rewrite it as one unbroken shot with no cuts.")
	}
	if !offscreenRef.MatchString(b.Theme+"\n"+b.Concept) && offscreenRef.MatchString(text) {
		problems = append(problems, "Your prompt invents an off-screen voice; keep speech only between people visibly in frame, or use natural sound with no dialogue.")
	}
	w.Prompt, w.usable, w.faulted = text, true, len(problems) > min(len(w.LeftOut), 1)
	return strings.Join(problems, " ")
}

// nameSpeaker puts in the speaker ID an H3 description's only spoken line lacks, unless the
// description marks several speakers.
func nameSpeaker(description string) string {
	at := h3SaysTag.FindStringIndex(description)
	if at == nil || strings.Count(description, "<d>") != 1 || h3ValidTag.MatchString(description) {
		return description
	}
	id := "(S1)"
	for i, marked := range h3Speaker.FindAllString(description, -1) {
		if strings.Contains(marked, ",") || i > 0 && marked != id {
			return description
		}
		id = marked
	}
	return description[:at[0]] + id + " " + description[at[0]:]
}

// cue is a phrase found in a text at a place, with its clause up to it; a phrase listed after another shares
// that one's.
type cue struct {
	phrase, lead string
	at           int
}

func cues(re *regexp.Regexp, text string) []cue {
	var out []cue
	end := 0
	for _, at := range re.FindAllStringIndex(text, -1) {
		lead := text[end:at[0]]
		if len(out) > 0 && listed.MatchString(lead) {
			lead = out[len(out)-1].lead
		} else if breaks := clauseBreak.FindAllStringIndex(lead, -1); len(breaks) > 0 {
			lead = lead[breaks[len(breaks)-1][1]:]
		}
		out, end = append(out, cue{strings.ToLower(text[at[0]:at[1]]), lead, at[0]}), at[1]
	}
	return out
}

// refusedInList reports whether what leads up to a phrase is the end of a list its sentence rules
// out from the start, as in "no cuts, music or".
func refusedInList(before string) bool {
	if breaks := sentenceBreak.FindAllStringIndex(before, -1); len(breaks) > 0 {
		before = before[breaks[len(breaks)-1][1]:]
	}
	at := strings.LastIndex(before, ",")
	return at >= 0 && orListed.MatchString(before[at+1:]) && ruledOut.MatchString(before[:at])
}

// requested are re's phrases the clip's theme, with the person's instruction, or its modifiers ask
// for, leaving out those they rule out ("no slow motion"). Context is only background: a chat or
// brief that mentions slowness doesn't ask for it.
func (b Brief) requested(re *regexp.Regexp) []string {
	var out []string
	for _, text := range append([]string{b.Theme}, b.Modifiers...) {
		for _, c := range cues(re, text) {
			if !ruledOut.MatchString(c.lead) && !ruledOutAfter.MatchString(text[c.at+len(c.phrase):]) && !refusedInList(text[:c.at]) {
				out = append(out, c.phrase)
			}
		}
	}
	return out
}

// asksViewer reports whether the clip asks for someone to face or speak to the viewer.
func (b Brief) asksViewer(re *regexp.Regexp) bool {
	return slices.ContainsFunc(b.requested(re), func(phrase string) bool { return !backTurned.MatchString(phrase) })
}

// Finish readies the writer's reply for the video model: it drops enclosing quotes and leads an
// H3 prompt with the first-frame line, since H3 reads the opening image as <Picture 1> only then.
func (b Brief) Finish(reply string) string {
	text := strings.TrimSpace(reply)
	if strings.Count(text, `"`) == 2 && strings.HasPrefix(text, `"`) && strings.HasSuffix(text, `"`) {
		// Only enclosing quotes go: a prompt may end on a quoted line.
		text = strings.TrimSpace(text[1 : len(text)-1])
	}
	if !Structured(b.Prompting) || b.Opening == nil || text == "" || h3.Led(text) {
		return text
	}
	return h3.FirstFrame + "\n\n" + strings.TrimSpace(strings.TrimPrefix(text, h3.FirstFrame))
}

// Unwritten is the prompt of an H3 clip that opens on a picture while no writer has written one. It
// describes nothing but the picture itself: the words that picture or clip was made from may tell another
// view or moment, which the model cuts to on its second frame.
const Unwritten = h3.FirstFrame + "\n\n" + h3.Description + " [Shot 1] Continuing directly from <Picture 1> in one continuous take at real-time speed, everyone and everything in it goes on from exactly where they are, in the same place, framing, light and style."
