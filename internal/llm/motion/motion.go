// Package motion writes a video model's motion prompt: one simple story, shot like a
// film, in the model's own format. Chat's Animate and Dream's clips share it.
package motion

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/wording"
)

// Natural keeps a clip's movement believable and its picture alive from its first frame to its last, as
// quiet or as wild as the scene, for every writer of a video prompt.
const Natural = `Movement is physically real unless asked otherwise: walking or running, each foot lands in its turn and holds as the weight shifts onto it, an animal's in its own gait; each action takes one clear path a body can follow, the camera keeps to its subject's pace, and bodies, clothing, held props and where things stand stay whole and consistent. The picture is alive from its first frame to its last, as quiet or as wild as the scene: whoever holds still still breathes, and the world goes on. Say this as movement seen.`

// Alive is Natural's aims alone, for Chat's model: Studio's own writer, told Natural, writes the clip wherever one
// grows out of a picture or another clip.
const Alive = `A clip's movement is physically real unless asked otherwise and its picture alive throughout, as quiet or wild as the scene; say this as movement seen.`

// Speaking says when someone speaks in a clip whose model has sound, for whoever decides what happens in it.
// It leaves the answer to the scene: neither who is there nor how many decides it, and silence is as good.
const Speaking = `The clip has sound, so the moment may turn on what someone says, a person on their own included, where it gives them a reason to say it aloud. Where words would only tell what is already seen, nobody speaks, and that is just as good.`

// Talking is the rule of a clip whose theme or modifier is about people speaking, and Answering who may come in for
// it, for whoever decides what happens.
const (
	Talking   = `People speak, as the theme or a modifier asks, a person on their own included.`
	Answering = `Someone comes in to answer only where the theme needs two; with nobody in frame, it plays out without words.`
)

// Sound is what whoever names a clip's idea is told of its sound, where nothing they were asked settles who
// speaks.
func Sound(audio bool) string {
	if !audio {
		return "The clip has no sound, so nobody speaks."
	}
	return "Where the request says who speaks, or that nobody does, that is so. " + Speaking + " Give the words themselves in the idea."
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
	// Directed is a Theme that is the person's own instruction, whose events are the clip's beats. Its
	// writer says whether it names any (Written.Open).
	Directed bool
	// Seeing is true when the opening image itself is attached to the request, and SeeingEnd when the
	// closing one is too, after it.
	Seeing, SeeingEnd bool
	// Opening is the picture the clip starts from: an image, or a clip it continues from its last
	// frame; Closing is the picture it ends on, if any. Without an opening picture the model
	// receives only the prompt, and Scene is what the clip opens on.
	Opening, Closing *items.Media
	Scene            string
	// Decided are the parts the theme and the modifiers state that they settle, which an idea leaves
	// alone; what the person's own words settle is their reader's to say. Talk is a theme or modifier
	// about people speaking, which may bring in someone to speak with.
	Decided Parts
	Talk    bool
	// Concept is the idea chosen for the clip (package ideas): what happens in it and how the camera
	// follows. "" where the request says what happens, or the clip is rewritten as it is.
	Concept string
	// Fresh is a new clip, not one rewritten or continued as it is, so it may cut where its model
	// holds people and places across a cut (Cuts).
	Fresh bool
	// OneTake is a clip Studio itself keeps to one take, whatever its prompt asks, as each of a storyboard's
	// shots is one.
	OneTake bool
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
	h3SaysTag    = regexp.MustCompile(`(?i)\bsays:\s*<d>`)
	h3ValidTag   = regexp.MustCompile(`(?i)\(S\d+(?:,S\d+)*\)\s*says:\s*<d>`)
	h3Speaker    = regexp.MustCompile(`\(S\d+(?:,S\d+)*\)`)
	h3DoubleSays = regexp.MustCompile(`(?i)\bsays\b[^.<\n]{1,60}\(S\d+(?:,S\d+)*\)\s*says:\s*<d>`)
)

// shots is how many shots the clip holds where the request says nothing of cuts, and the most it may hold
// where that asks for them. One that ends on a picture, or that Studio keeps to one take, is always one. Otherwise a clip that opens on
// a picture stays one take, so nobody's look drifts across a cut nobody asked for, unless it is new and
// its model holds people across one: then it may cut once, and a long one as its scene needs. A new clip
// from words alone may cut once from cutSeconds on.
func (b Brief) shots() (usual, most int) {
	if b.Closing != nil || b.OneTake {
		return 1, 1
	}
	seconds := b.clipSeconds()
	most = Shots(seconds)
	switch {
	case b.Opening != nil && !(b.Fresh && Cuts(b.Prompting, seconds)), b.Fresh && seconds < cutSeconds:
		return 1, most
	case b.Fresh && seconds < LongSeconds:
		return min(most, 2), most
	}
	return most, most
}

// guide is the model's guide for this clip, as the Library has it.
func (b Brief) guide() string {
	return target.GuideIn(b.Model, b.Guides, target.GuideRun{Kind: "video", Opens: b.Opening != nil, Ends: b.Closing != nil})
}

// chatLed reports whether the context's conversation decides what happens where the person's words don't:
// no theme does, and nothing is made to be shown in the clip.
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

// Instruction assembles the motion writer's system prompt. Rules added to a long text are lost, so each is said once
// and only to a clip that needs it (TestTheClipWriterStaysShort): what an idea settles isn't said again beside one,
// and how a guide has its model's prompts written is the guide's to say. What a request means is for the writer to
// read, so what lifts a rule is said here once and not decided for it.
func (b Brief) Instruction() string {
	var parts []string
	add := func(text string) { parts = append(parts, text) }
	seconds := b.clipSeconds()
	length := strconv.FormatFloat(seconds, 'f', -1, 64)
	sectioned, guided := Structured(b.Prompting), len(b.Guides) > 0
	opening := b.opening()
	receives := "your prompt and the opening image as its first frame."
	switch {
	case b.Opening == nil:
		receives = "only your prompt, so open on the scene below in full; everything that happens grows out of it."
	case b.Closing != nil:
		receives = "your prompt, the opening image as its first frame and the closing image as its last frame. Whatever differs between them happens on screen as one continuous action, paced to reach the closing image exactly at the final frame, never arriving early."
	}
	add("You direct a clip for the video model " + b.Model + ". It receives " + receives)
	if b.Opening != nil {
		if b.Opening.Kind == "video" {
			add("This continues an existing clip from its last frame. What the source tells has already happened: carry on into what comes next, filmed afresh.")
		}
		seen := "The opening image is attached: go by what you see, with the source as context."
		if !b.Seeing {
			seen = "You can't see the image: go by what the source says of it."
		} else if b.SeeingEnd {
			seen += " The closing image is attached after it."
		}
		add(seen)
	}
	shots, most := b.shots()
	cuts := ""
	if most > 1 {
		cuts = "cuts, "
	}
	wins := "What the theme, a modifier or the request asks for wins over the rest of this, on " + cuts + "the camera, who speaks and to whom, if anyone, and what could never happen."
	if b.Opening != nil {
		frame := " Even then the clip opens on its image exactly as it is, framing included, with nobody and nothing it doesn't show"
		if b.Closing != nil {
			frame = " Even then the clip opens and ends on its images exactly as they are, framing included, and opens with nobody and nothing the first doesn't show"
		}
		wins += frame + ", or the model cuts away from it at once; whatever else comes in after."
	}
	add(wins)
	add("Name each person, animal or object by its visible features, in the same few words each time, and keep everyone's look, build and outfit, and the place, style and light, as " + opening + " has them. " +
		prompts.Footage + " Let nothing impossible happen. Show one readable action at a time, and add no on-screen text.")
	add(b.gaze())
	add(b.happens(seconds))
	add(Natural)
	add(b.lasts(seconds, length, shots, most))
	pace := "Everything moves at real-time 1x speed, in slow motion only where that is asked for."
	if b.Closing == nil {
		pace += " What happens fills the clip."
	}
	add(pace)
	add(b.camera(guided))
	seen := " Describe only what is seen and heard."
	if b.Audio {
		if guided {
			seen = ""
		}
		add(b.speech(seconds))
	} else {
		add("This model makes no sound: show anyone talking by their lips and gestures.")
		seen = " Describe only what is seen."
	}
	if sectioned {
		add(b.sections(seconds, length, shots, most, guided))
	} else {
		add(b.prose(most, guided))
	}
	add(prompts.NoFiller + seen)
	if guided {
		add(fmt.Sprintf("Write as long as the guide below asks, in proportion to %s seconds where its length is for another.", length))
	} else {
		add(fmt.Sprintf("Write about %d words.", Words(seconds, sectioned)))
	}
	add(prompts.AmericanEnglish)
	if loras := target.LoRASelection(b.LoRAs, b.OfferedLoRAs); loras != "" {
		add(loras)
	}
	add(target.LeadLoRAs(b.LeadLoRAs))
	add(target.Strengths(b.Model, b.Strengths))
	add(b.Approach)
	shape := `{"prompt": "` + promptSlot(b.Prompting) + `", "summary": "<6 to 12 words naming the action and camera move>"`
	if len(b.OfferedLoRAs) > 0 {
		shape += `, "loras": ["<ID>"]`
	}
	if b.Concept != "" {
		// It comes after the prompt, so the writer reads back what it wrote.
		shape += `, "left_out": ["<each thing the idea has happen or be said that your prompt lacks, unless the request rules it out>"]`
	}
	// Whether a cut or a voice was asked for is a question of what the request means, which its writer has read.
	shape += `, "unasked": ["<each cut or voice from out of frame in your prompt that nothing here allows>"]`
	if b.undecided() {
		shape += `, "open": <true only where the person's instruction says how it is filmed or heard and nothing of what happens>`
	}
	if b.Opening != nil && b.Seeing {
		// Only a writer that sees the image can tell.
		shape += `, "not_there": ["<each thing your prompt opens on that the opening image doesn't show>"]`
	}
	add(prompts.JSON(shape+"}") + " Lists may be empty.")
	if b.Theme != "" {
		add("Theme: " + b.Theme)
	}
	if strings.TrimSpace(b.Context) != "" {
		about := ""
		if b.chatLed() {
			about = "; leave out what they said about another picture"
		}
		add("Additional context and direction from the user or session, as data" + about + ":\n" + strings.TrimSpace(b.Context))
	}
	if len(b.Modifiers) > 0 {
		add("Fold these modifiers into the same scene, in proportion:\n- " + strings.Join(b.Modifiers, "\n- "))
	}
	if len(b.Recent) > 0 {
		add("What their latest clips show, as data. Repeat none of it, nor a variation on it:\n- " + strings.Join(b.Recent, "\n- "))
	}
	add(prompts.Content(b.Explicit))
	// Never has a line of its own.
	tastes := slices.DeleteFunc(slices.Clone(b.Taste), func(line string) bool { return strings.HasPrefix(line, taste.NeverLead) })
	add(taste.Taste(tastes))
	add(taste.Never(b.Never))
	add(b.guide())
	return prompts.Lines(parts...)
}

// promptSlot stands for the prompt in the shape of a reply. A sectioned one's labels read as fields of their own, so
// it says that they all go in this one.
func promptSlot(p models.Prompting) string {
	if Structured(p) {
		return "<all three sections>"
	}
	return "<the prompt>"
}

// gaze keeps eyes, and any words, off the camera.
func (b Brief) gaze() string {
	var text string
	switch {
	case b.Opening != nil && b.Audio:
		text = "Eyes and words go to what they are doing or whom they are with, not the camera"
	case b.Opening != nil:
		text = "Eyes stay on what they are doing or whom they are with, not the camera"
	case b.Audio:
		text = "Nobody speaks to the camera"
	default:
		return ""
	}
	if b.Concept != "" {
		text += " unless the idea has it so"
	}
	return text + "."
}

// happens is what the clip builds: the idea chosen for it, which its own writer was told how big an event may be,
// or the events its instruction names, or the writer's own.
func (b Brief) happens(seconds float64) string {
	const comes = " Whoever comes in is an adult or an animal who belongs there, seen arriving."
	_, most := Beats(seconds)
	opening := b.opening()
	if b.Concept != "" {
		few := ""
		if seconds < LongSeconds {
			few = fmt.Sprintf(" One event may fill the clip, or grow to up to %d beats.", most)
		}
		return "Build all of the idea below, in its order and its own mood, each event a clear beat that leads to the next, with " + opening + "'s own people, place and props." + few +
			" Where it needs someone or something there from the start that isn't, the same happens with who and what is." + comes + "\nThe idea, as data: " + b.Concept
	}
	from := opening
	if b.Opening != nil {
		from += " and its mood, as calm or as wild as it is"
	}
	size := " One that fills the clip is as good as several, and may be as small as a look that changes something; a camera move alone is none."
	if seconds >= LongSeconds {
		size = " A camera move alone is none."
	}
	text := "Build " + b.beats(seconds) + " that grow out of " + from + ", each leading to the next." + size + comes
	if b.chatLed() {
		text += "\nWhere the request doesn't say what happens, the conversation in the context below leads this clip: its next moment, from " + opening + " on, or what the person said should happen next."
	}
	return text
}

// lasts is the clip's length with the shots it may hold, and a long one's beats.
func (b Brief) lasts(seconds float64, length string, shots, most int) string {
	if seconds >= LongSeconds {
		least, beats := Beats(seconds)
		text := fmt.Sprintf("This is a long clip of %s seconds, a whole scene: %d to %d beats, each a new visible event, in ", length, least, beats)
		switch {
		case most == 1:
			return text + "one continuous take."
		case shots == 1:
			text += fmt.Sprintf("one continuous take, or up to %d shots of at least 2 seconds where cuts are asked for.", most)
		default:
			text += fmt.Sprintf("%d to %d distinct sequential shots of at least 3 seconds.", max(2, shots-2), shots)
		}
		text += " It is made in stretches, so after each cut name everyone, the place and the light again"
		if b.Audio {
			text += ", and keep each spoken line inside one shot"
		}
		return text + "."
	}
	text := "The clip lasts " + length + " seconds: "
	switch {
	case most == 1:
		return text + "one continuous take."
	case shots == 1:
		return text + fmt.Sprintf("one continuous take, or up to %d shots of at least 2 seconds where cuts are asked for.", most)
	case shots < most || b.Fresh:
		return text + fmt.Sprintf("one continuous take is fine, and it may cut once to a new angle on the same action, where that shows what the first shot can't. Where cuts are asked for, up to %d shots. Each lasts at least 2 seconds.", most)
	}
	return text + fmt.Sprintf("up to %d shots, at least two unless one continuous take is asked for, each at least 2 seconds long. Each later one, cut to on an action or a line, shows what the shot before couldn't.", shots)
}

// speech is who speaks in a clip whose model has sound, and how.
func (b Brief) speech(seconds float64) string {
	words := " Where someone speaks, they say what only this person would just then, in 3 to 10 words."
	if b.Decided.Silent {
		// Whoever speaks all the same has their words from the person.
		words = ""
	} else if b.Concept != "" {
		words = " Say the words the idea gives, as it gives them, or where it gives none what only this person would say just then, in 3 to 10 words."
	}
	rule := b.speechRule()
	if rule != Speaking {
		rule = "This model makes sound and speech. " + rule
	}
	return fmt.Sprintf("%s%s Lines are lip-synced by a visible speaker, unless a voice from out of frame is asked for or in the idea, in a voice that suits them, after the first second and before the last: at most two speakers and about %d spoken words in all.",
		rule, words, Speech(seconds))
}

// prose is the form of a prompt written as plain text.
func (b Brief) prose(most int, guided bool) string {
	text := "Write one paragraph in the present tense, in time order."
	if b.Opening == nil && !guided {
		text += " Say how close and from where it opens."
	}
	// The guide says how much of a picture the model already sees to describe.
	if b.Opening != nil && !guided {
		text += " Describe what moves and changes, not what the opening image already shows."
	}
	if most > 1 {
		text += " Name any cut with the new size and angle and what it shows."
	}
	if b.Audio {
		text += " Put each spoken line in double quotes right after its speaker and voice. Name what is heard of the place and each action where it happens, without music unless it is asked for."
	}
	return text
}

// sections is the form of a prompt written in sections. A guide says how they are written, so beside one only what
// Studio checks, or has decided of this clip, is said.
func (b Brief) sections(seconds float64, length string, shots, most int, guided bool) string {
	lead := ""
	if b.Opening != nil {
		lead = ", as Studio adds the first-frame line itself"
	}
	const shown = "any distinctive build that must stay and nothing else the picture already shows, then the motion"
	ends := ""
	if b.Closing != nil {
		ends = ", and end it on the composition <Picture 2> shows"
	}
	if guided {
		opens := "the style and the opening composition in full"
		if b.Opening != nil {
			opens = "one short clause that ties it to <Picture 1>, with " + shown + ends
		}
		return `Write the guide's three sections in order, with nothing before them` + lead + `: integrated_multimodal_description:, overall_soundscape: and non_diegetic_music:, which is N/A unless music is asked for. Begin with "[Shot 1]" and ` + opens + "."
	}
	opens := `"[Shot 1] {style}, {shot size and angle} of {who or what, and where} ...", the opening composition in full.`
	if b.Opening != nil {
		opens = `"[Shot 1] {style}, {shot size} of {who or what} shown in <Picture 1>.", with ` + shown + ends + "."
	}
	later := " It is one shot, so write no later shot markers."
	if most > 1 {
		later = fmt.Sprintf(` Begin each later shot with its cut time, strictly increasing and inside the %s seconds: "[Shot 2] At %s, the camera cuts to {shot size and angle} of {what it shows}".`, length, h3CutTime(seconds))
		if shots == 1 {
			later = " Only where cuts are asked for: b" + strings.TrimPrefix(later, " B")
		}
	}
	voices, sounds := "", "N/A"
	if b.Audio {
		voices = ` Mark each speaker with a stable ID right after the phrase that first introduces them and their voice: {who they are and their voice} (S1) says: <d>[{language}] {their words}.</d> Write "says:" once, and inside <d> only the language and the words, which end with one period, question mark or exclamation mark. The language is the words' own, English unless another is asked for.`
		sounds = "one to four sentences of ambience, the sounds of the actions and non-verbal human sounds, without dialogue."
	}
	return fmt.Sprintf(`Write in MiniMax H3's own format: these sections in this order, each on one line after its label, with a blank line between and nothing before them%s. {Braces} stand for your own words.
integrated_multimodal_description: the timeline, in the present tense. Begin %s%s Write each camera move as a clear action; "at slow speed" makes slow motion.%s
overall_soundscape: %s
non_diegetic_music: N/A, or, where music is asked for, one to three sentences of its instruments, tempo and dynamics.`, lead, opens, later, voices, sounds)
}

// camera is how the clip is shot: the request's or the idea's own move, or whatever shows this action best. How a
// shot is framed is said with the form of the prompt.
func (b Brief) camera(guided bool) string {
	words := ""
	if guided {
		words = ", in the guide's own camera words"
	}
	return "Give each shot one purposeful camera behavior" + words + ": move it as the request or the idea says, or film this action the way it is best seen, moving or still."
}

// undecided reports whether only the writer can say if the person's instruction names what happens.
func (b Brief) undecided() bool { return b.Directed && b.Concept == "" }

// speechRule says who speaks in the clip: whoever the person's words, the theme or a modifier have speak,
// then whoever the idea does, and without one whoever the scene does (Speaking).
func (b Brief) speechRule() string {
	switch {
	case b.Decided.Silent:
		return "Nobody speaks, as the theme or a modifier asks, unless the person's own words have someone speak."
	case b.Talk && b.Concept != "":
		return Talking
	case b.Talk:
		return Talking + " " + Answering
	case b.Concept != "":
		return "The idea decides who speaks, and where it has nobody speak, nobody does."
	case b.Decided.Speech:
		return "Speech is as the theme or a modifier asks, and none where they rule it out."
	}
	return Speaking
}

// Beats is the fewest and most events a clip of seconds shows clearly: at most about one every 2 to 3
// seconds, where one that fills the clip is as good, and in a long clip's scene one every 3 to 5.
func Beats(seconds float64) (least, most int) {
	switch {
	case seconds >= LongSeconds:
		shots := Shots(seconds)
		return max(4, shots-2), max(5, shots)
	case seconds > 8:
		return 1, 4
	case seconds > 4:
		return 1, 3
	default:
		return 1, 2
	}
}

// beats is what a clip without an idea builds: the events its instruction names, or how many of its own. A long
// clip's length says how many (lasts).
func (b Brief) beats(seconds float64) string {
	_, most := Beats(seconds)
	switch {
	case b.Directed:
		return fmt.Sprintf("every event the person's instruction names, in its order and none left out, each a clear beat (up to %d connected beats where it names one or none),", most)
	case seconds < 5 && len(b.Guides) > 0:
		return "as many connected beats as the guide gives a clip this short,"
	case seconds < LongSeconds:
		return fmt.Sprintf("up to %d connected beats", most)
	}
	return "connected beats"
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
	// Unasked is what the writer says its prompt has that nothing asked for or allowed: a cut or an unseen voice.
	Unasked events `json:"unasked,omitempty"`
	// Open is the writer's word that the person's instruction leaves what happens open.
	Open answer `json:"open,omitempty"`
	// By is the text model that wrote it.
	By string `json:"-"`
	// fields are the reply's other fields that hold text, as a sectioned prompt's sections may be among them
	// (h3.Sectioned).
	fields map[string]string
	usable bool
	// faulted is a prompt found to have more wrong with it than what it leaves out.
	faulted bool
}

// UnmarshalJSON reads a reply whose prompt is text, or an object of its sections.
func (w *Written) UnmarshalJSON(data []byte) error {
	type plain Written
	reply := struct {
		*plain
		Prompt json.RawMessage `json:"prompt"`
	}{plain: (*plain)(w)}
	if err := json.Unmarshal(data, &reply); err != nil {
		return err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return err
	}
	w.Prompt, w.fields = "", map[string]string{}
	if len(reply.Prompt) > 0 && reply.Prompt[0] == '{' {
		if err := json.Unmarshal(reply.Prompt, &w.fields); err != nil {
			return err
		}
		if h3.Sectioned("", w.fields) == "" {
			return errors.New("the prompt is an object without a section")
		}
		return nil
	}
	for name, value := range fields {
		var text string
		if json.Unmarshal(value, &text) == nil {
			w.fields[name] = text
		}
	}
	if len(reply.Prompt) == 0 {
		return nil
	}
	return json.Unmarshal(reply.Prompt, &w.Prompt)
}

// events are things that happen, read from whatever a writer answers with, as an answer about a prompt is
// no reason to lose the prompt: a string is one, and any other shape none.
type events []string

// answer is a yes or no, where any other shape is no, for the same reason.
type answer bool

func (a *answer) UnmarshalJSON(data []byte) error {
	*a = string(data) == "true" || string(data) == `"true"`
	return nil
}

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
	note("The prompt has, unasked: ", w.Unasked)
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
	if len(w.Unasked) > 0 {
		problems = append(problems, "By your own account your prompt has what nothing asked for: "+strings.Join(w.Unasked, "; ")+". Write it again without that.")
	}
	w.Open = w.Open && answer(b.undecided())
	if Structured(b.Prompting) {
		text = h3.Sectioned(text, w.fields)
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
		if usual, most := b.shots(); strings.Contains(description, fmt.Sprintf("[Shot %d]", most+1)) {
			problems = append(problems, fmt.Sprintf("Your prompt has more shots than the clip can hold, which is %d; write no later [Shot %d].", most, most+1))
		} else if b.Seconds >= LongSeconds && usual > 1 && !strings.Contains(description, "[Shot 2]") {
			problems = append(problems, "This is a long clip: unless the request asks for one take, add later [Shot 2], [Shot 3], ... cuts that advance the scene.")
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
