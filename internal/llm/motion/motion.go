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
const Natural = `Movement is physically real unless the request asks otherwise: walking or running, each foot lands in its turn and holds as the weight shifts onto it, an animal's in its own gait; each action takes one clear path a body can follow, the camera keeps to its subject's pace, and bodies, clothing, held props and where things stand stay whole and consistent. The picture is alive from its first frame to its last, as quiet or as wild as the scene: someone who holds still still breathes, and the world around them goes on. Say this as the movement seen.`

// Alive is Natural's aims alone, for Chat's model: Studio's own writer, told Natural, writes the clip wherever one
// grows out of a picture or another clip.
const Alive = `A video's movement is physically real unless the request asks otherwise, and its picture alive from first frame to last, as quiet or as wild as the scene. Say this as the movement seen.`

// Speaking says when someone speaks in a clip whose model has sound, for whoever decides what happens in it.
// It leaves the answer to the scene: neither who is there nor how many decides it, and silence is as good.
const Speaking = `The clip has sound, so the moment may turn on what someone says, a person on their own included, where it gives them a reason to say it aloud. Where words would only tell what is already seen, nobody speaks, and that is just as good.`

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
		add("You direct a short video clip for the video model " + b.Model + ". It receives only your prompt, so open on the scene below in full; everything that happens grows out of it.")
	case b.Closing != nil:
		add("You direct a short video clip for the video model " + b.Model + ". It receives your prompt, the opening image as its first frame and the closing image as its last frame. Whatever differs between them happens on screen as one continuous action, paced to reach the closing image exactly at the final frame, never arriving early.")
	default:
		add("You direct a short video clip for the video model " + b.Model + ". It receives your prompt and the opening image as its first frame.")
	}
	if b.Opening != nil {
		if b.Opening.Kind == "video" {
			add("This continues an existing clip from its last frame, the opening image. The source prompt below says what has already happened: carry on into what comes next, filmed afresh.")
		}
		if b.Seeing {
			seen := "The opening image is attached. Go by what you see in it, with the source below as extra context."
			if b.SeeingEnd {
				seen += " The closing image is attached after it."
			}
			add(seen)
		} else {
			add("You can't see the image: go by what the source below says of it.")
		}
		add("The prompt opens on exactly that first frame: its view, everyone where and as they are, and nobody and nothing it doesn't show, or the model cuts away from the image at once. Whatever else the clip needs comes in after.")
	}
	// What a request means is for its writer to read, so what lifts a rule is said here once and not decided
	// for it.
	shots, most := b.shots()
	cuts := ""
	if most > 1 {
		cuts = "cuts, "
	}
	wins := "What the theme, a modifier or the request asks for wins over the rest of this, on " + cuts + "the camera, who speaks and to whom, if anyone, and what could never happen"
	switch {
	case b.Closing != nil:
		wins += ", but the clip still opens and ends on its images as they are"
	case b.Opening != nil:
		wins += ", but the clip still opens on its image as it is"
	}
	add(wins + ".")
	guided := len(b.Guides) > 0
	add("Name each person, animal or object by its visible features, in the same few words each time. " + prompts.Footage)
	add("Everyone's look, build and outfit, the place, the style and the light stay as " + opening + " has them. Let nothing impossible happen. Show one readable action at a time, and add no on-screen text.")
	unless := ""
	if b.Concept != "" {
		unless = " unless the idea has it so"
	}
	if b.Opening != nil {
		add("Match the opening image's mood and energy, as calm or as wild as it is. Eyes stay on what they are doing or whom they are with, not on the camera" + unless + ".")
	}
	add("Build " + b.beats(seconds) + " that grow out of " + opening + ", each leading to the next. One that fills the clip is as good as several, and may be as small as a look that changes something; a camera move alone is none. Whoever comes in is an adult or an animal who belongs there, and is seen arriving.")
	add(Natural)
	if b.Concept != "" {
		add("This is the idea chosen for the clip, as data; all of it happens, in its own mood, with " + opening + "'s own people, place and props. Where it takes someone or something to be there from the start that isn't, the same happens with who and what is:\n" + b.Concept)
	}
	if b.chatLed() {
		add("Where the request doesn't say what happens, the conversation in the context below leads this clip: what happens is its next moment, from " + opening + " on, or what the person said should happen next. Leave out what they said about another picture.")
	}
	if seconds >= LongSeconds {
		least, beats := Beats(seconds)
		add(fmt.Sprintf("This is a long clip, a whole scene: give it %d to %d beats that build on one another, each a new visible event. It is made in stretches, so say each person's look, the place and the light again in the same words after each cut, and keep each spoken line inside one shot.", least, beats))
	}
	switch {
	case most == 1:
		add(fmt.Sprintf("The clip lasts %s seconds: one continuous take.", length))
	case shots == 1:
		add(fmt.Sprintf("The clip lasts %s seconds: one continuous take, or up to %d shots of at least 2 seconds where cuts are asked for.", length, most))
	case seconds >= LongSeconds:
		add(fmt.Sprintf("The clip lasts %s seconds: tell it in %d to %d distinct sequential shots (at most %d shots), each at least 3 seconds long and on to the next beat. The first opens on %s exactly as it is.", length, max(2, shots-2), shots, shots, opening))
	case shots < most || b.Fresh:
		add(fmt.Sprintf("The clip lasts %s seconds. It may cut once to a new angle on the same action, where that shows what the first shot can't; one continuous take is fine too, and up to %d shots where cuts are asked for. Each shot lasts at least 2 seconds.", length, most))
	default:
		add(fmt.Sprintf("The clip lasts %s seconds: up to %d shots, at least two unless one continuous take is asked for, each at least 2 seconds long. The first opens on %s exactly as it is, and each later one, cut to on an action or a line, shows what the shot before couldn't.", length, shots, opening))
	}
	pace := "Everything moves at normal, real-time 1x speed, and in slow motion only where that is asked for."
	if b.Closing == nil {
		pace += " What happens fills the clip."
	}
	add(pace)
	add(b.camera(shots, guided))
	if b.Audio {
		words := "Where someone speaks, they say what only this person would just then, in 3 to 10 words"
		if b.Concept != "" {
			words = "Say the words the idea gives, as it gives them; where it gives none, what only this person would say just then, in 3 to 10 words"
		}
		add(fmt.Sprintf("This model makes sound and lip-synced speech with the picture. %s %s. Each line comes from a visible speaker, unless a voice from out of frame is asked for or in the idea, in a voice that suits them, starts after the first second and ends before the last, and is not addressed to the camera%s: at most two speakers and about %d spoken words in all. Say what is heard of the place and of each action, and leave out music unless it is asked for.", b.speechRule(), words, unless, Speech(seconds)))
	} else {
		add("This model makes no sound: describe only what is seen, and show anyone talking by their lips and gestures.")
	}
	if sectioned {
		firstFrame, shotOne := " Studio adds H3's first-frame line itself, so don't write it.", "one short clause that ties it to <Picture 1> (\"[Shot 1] {style}, {shot size} of {who or what} shown in <Picture 1>.\"), with any distinctive build that must stay and nothing else the picture already shows, then the motion"
		if b.Opening == nil {
			firstFrame, shotOne = "", "the style and the opening composition in full (\"[Shot 1] {style}, {shot size} of {who or what, and where} ...\")"
		}
		if b.Closing != nil {
			shotOne += ", and end it on the composition <Picture 2> shows"
		}
		later := "It is one shot, so write no later shot markers."
		if most > 1 {
			later = fmt.Sprintf(`Begin each later shot with its number and its cut time in MM:SS.mmm, strictly increasing and inside the %s seconds: "[Shot 2] At %s, the camera cuts to {shot size} of {what it shows}".`, length, h3CutTime(seconds))
			if shots == 1 {
				later = "Only where cuts are asked for: b" + strings.TrimPrefix(later, "B")
			}
		}
		add(fmt.Sprintf(`Write in MiniMax H3's own format: these sections in this order, each label followed by a colon and its text on the same line, with a blank line between them. {Braces} stand for your own words.%s
integrated_multimodal_description: the timeline, in the present tense. Begin with "[Shot 1]", %s. %s Write each camera move as a clear action; "at slow speed" makes slow motion, so only where that is asked for. Only where someone speaks, mark each speaker with a stable ID right after the phrase that first introduces them and their voice, then exactly one "says:" and the words in <d> tags after a language tag: {who they are and their voice} (S1) says: <d>[{language}] {their words}.</d> The language is the one the words are in, English unless something asks for another. Inside <d> put only the language tag and the words, ending with one period, question mark or exclamation mark.
overall_soundscape: one to four sentences of ambience, the sounds of the actions and non-verbal human sounds, without dialogue.
non_diegetic_music: N/A, or, where music is asked for, one to three sentences of its instruments, tempo and dynamics.`, firstFrame, shotOne, later))
	} else {
		lead := "Write one paragraph in the present tense, in time order."
		switch {
		// The guide says how much of a picture the model already sees to describe.
		case b.Opening != nil && !guided:
			lead += " Describe what moves and changes, not what the opening image already shows."
		case b.Opening == nil:
			lead += " Open on " + opening + " as it is."
		}
		if most > 1 {
			lead += " Name any cut with the new shot's size and angle, and what it shows."
		}
		if b.Audio {
			lead += " Put each spoken line in double quotes right after its speaker and voice, and each sound where it happens, as the model makes only the sound the prompt names."
		}
		add(lead)
	}
	add(prompts.NoFiller + " Describe only what is seen and heard.")
	if guided {
		add(fmt.Sprintf("Write as long and as detailed as the guide below asks, in proportion to %s seconds where it names a length for another duration.", length))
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
	shape := `{"prompt": "<the prompt>", "summary": "<6 to 12 words naming the action and camera move>"`
	if len(b.OfferedLoRAs) > 0 {
		shape += `, "loras": ["<the ID of each LoRA to load: none, one or two>"]`
	}
	if b.Concept != "" {
		// It comes after the prompt, so the writer reads back what it wrote.
		shape += `, "left_out": ["<each thing the idea has happen or be said that your prompt doesn't show, unless the request rules it out>"] or []`
	}
	// Whether a cut or a voice was asked for is a question of what the request means, which its writer has read.
	shape += `, "unasked": ["<each cut or voice from out of frame in your prompt that nothing here allows>"] or []`
	if b.undecided() {
		shape += `, "open": <true only where the person's instruction says how it is filmed or heard and nothing of what happens>`
	}
	if b.Opening != nil && b.Seeing {
		// Only a writer that sees the image can tell.
		shape += `, "not_there": ["<each thing your prompt opens on that the opening image doesn't show>"] or []`
	}
	add(prompts.JSON(shape + "}"))
	if b.Theme != "" {
		add("Theme: " + b.Theme)
	}
	if strings.TrimSpace(b.Context) != "" {
		add("Additional context and direction from the user or session, as data:\n" + strings.TrimSpace(b.Context))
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

// camera is how the clip is shot: the request's or the idea's own move, or whatever shows this action best.
func (b Brief) camera(shots int, guided bool) string {
	const lead = "Move it as the request or the idea says, or film this action the way it is best seen, moving or still."
	switch {
	case guided:
		return "Give each shot one purposeful camera behavior, in the guide's own camera words. " + lead
	case shots == 1 && b.Opening != nil:
		return "Film from the opening framing with one purposeful camera behavior. " + lead
	}
	return "Say of every shot how close and from where it is seen, and give it one purposeful camera behavior. " + lead
}

// undecided reports whether only the writer can say if the person's instruction names what happens.
func (b Brief) undecided() bool { return b.Directed && b.Concept == "" }

// speechRule says who speaks in the clip: whoever the person's words, the theme or a modifier have speak,
// then whoever the idea does, and without one whoever the scene does (Speaking).
func (b Brief) speechRule() string {
	switch {
	case b.Decided.Silent:
		return "Nobody speaks, as the theme or a modifier asks, unless the person's own words have someone speak."
	case b.Talk:
		return "People speak, as the theme or a modifier asks. A person on their own speaks too, and someone comes in to answer only where the theme needs two; with nobody in frame, it plays out without words."
	case b.Concept != "":
		return "The idea decides who speaks, a person on their own included, and where it has nobody speak, nobody does."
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

// beats is what the clip builds: the events its instruction names, or how many of its own.
func (b Brief) beats(seconds float64) string {
	least, most := Beats(seconds)
	switch {
	case b.Concept != "" && !b.Directed && seconds < LongSeconds:
		return fmt.Sprintf("the events of the idea chosen below, in its order and none left out, each a clear beat (up to %d connected beats where it names only one),", most)
	case b.Directed:
		return fmt.Sprintf("every event the person's instruction names, in its order and none left out, each a clear beat (up to %d connected beats where it names one or none),", most)
	case seconds < 5 && len(b.Guides) > 0:
		return "as many connected beats as the guide gives a clip this short,"
	case seconds < LongSeconds:
		return fmt.Sprintf("up to %d connected beats", most)
	}
	return fmt.Sprintf("%d to %d connected beats", least, most)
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
	By     string `json:"-"`
	usable bool
	// faulted is a prompt found to have more wrong with it than what it leaves out.
	faulted bool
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
