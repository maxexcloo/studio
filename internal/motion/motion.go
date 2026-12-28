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
	"github.com/maxexcloo/studio/internal/store"
)

const (
	H3Family     = radiance.H3Family
	H3FirstFrame = h3.FirstFrame
)

// Brief is what the motion writer knows of a clip.
type Brief struct {
	// Model names the video model to the writer; Family, its model family, decides the format.
	Model, Family string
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
	// Seeing is true when the opening image itself is attached to the request.
	Seeing bool
	// Opening is the picture the clip starts from: an image, or a clip it continues from its last
	// frame; Closing is the picture it ends on, if any. Without an opening picture the model
	// receives only the prompt, and Scene is what the clip opens on.
	Opening, Closing *store.Media
	Scene            string
	// Plan, which Dream sets, suggests the clip's energy and limits its shots so its clips vary;
	// CameraHint suggests a varied camera move when Plan is nil and the theme does not fix one;
	// Recent are earlier clips' action summaries it should differ from.
	Plan       *Plan
	CameraHint string
	Recent     []string
	// Explicit lets the clip be as sensual or explicit as the theme or request for an account with
	// Uncensored Models.
	Explicit bool
	// Taste carries the person's taste steering lines (likes, preferences and dislikes); Never is
	// what the person's taste never includes.
	Taste []string
	Never []string
	// LoRAs are descriptions and prompting guides of LoRAs already loaded on this clip.
	LoRAs []string
	// OfferedLoRAs are candidate LoRAs ("id (details and prompting guide)") the writer may load up
	// to two of only where they genuinely fit the opening picture/scene and motion.
	OfferedLoRAs []string
}

// Plan is a clip's variety slot: each part is what the writer is told. Story, Camera, Lens and
// Tone come from the craft catalogues; Speech is how its spoken line is used, "" for a clip that
// carries itself on sound alone.
type Plan struct {
	Energy  string `json:"energy"`
	Shots   int    `json:"shots"`
	Story   string `json:"story,omitempty"`
	Camera  string `json:"camera,omitempty"`
	Lens    string `json:"lens,omitempty"`
	Tone    string `json:"tone,omitempty"`
	Speech  string `json:"speech,omitempty"`
	Summary string `json:"summary,omitempty"`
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

// Words is how long a motion prompt for a clip of seconds runs, unless its guide says; H3's
// sectioned timeline runs longer than a paragraph.
func Words(seconds float64, h3 bool) int {
	if h3 && seconds >= LongSeconds {
		return min(450, int(80+14*seconds))
	}
	if h3 {
		return min(200, int(60+12*seconds))
	}
	return min(160, int(35+10*seconds))
}

// Speech is the most words a clip of seconds can speak and still leave room for action.
func Speech(seconds float64) int { return max(4, int(2*seconds)) }

var (
	cutAsk       = regexp.MustCompile(`(?i)\b(cuts?|multi-shot|multiple shots|several shots|two shots|three shots)\b`)
	oneTakeAsk   = regexp.MustCompile(`(?i)\b(one continuous (?:shot|take)|no (?:\w+ )?cuts?|without cuts?|single[- ]take|unbroken (?:shot|take))\b`)
	proseCut     = regexp.MustCompile(`(?i)\b(cuts? to (?:a |an |the )?|hard cut|jump cut|over-the-shoulder)\b`)
	offscreenRef = regexp.MustCompile(`(?i)\b(off[- ]?(?:screen|frame) voice|voice (?:from )?off[- ]?(?:screen|frame)|from off[- ]?(?:screen|frame)[^.,;]{0,25}voice|second voice (?:answers|replies))\b`)
	slowAsk      = regexp.MustCompile(`(?i)\b(slow[- ]?mo(?:tion)?|at slow speed|slow down|slowly|speed ramp|bullet[- ]?time)\b`)
	slowCue      = regexp.MustCompile(`(?i)\b(slow[- ]?mo(?:tion)?|at slow speed|slowly|slow (?:push|pull|pan|tilt|zoom|track|arc|glide|drift|motion|movement|pace|turn)|gradually|linger(?:s|ing)?|creeping|unhurried|measured (?:pace|timing)|(?:soft|slight|gentle|subtle) lag|lags? (?:a beat|behind)|lagging (?:a beat|behind)|(?:background|surroundings|scene|world|crowd|room|everything(?: else)?) (?:remains?|holds?|stays?) still)\b`)
	// spoken is a prompt's speech, in H3's tags or in quotes.
	spoken = regexp.MustCompile(`(?is)<d>.*?</d>|"[^"]*"|“[^”]*”`)
	// clauseBreak ends a clause; listed joins one named thing to the next.
	clauseBreak  = regexp.MustCompile(`(?i)[.,;:!?\n]|\b(?:and|but|then)\b`)
	listed       = regexp.MustCompile(`(?i)^[\s,]*(?:(?:or|and|nor)\s+)?$`)
	ruledOut     = regexp.MustCompile(`(?i)\b(?:no|not|never|avoid(?:s|ing)?|without|\w+n['’]t|instead of|rather than)\b`)
	heard        = regexp.MustCompile(`(?i)\b(?:sounds?|music|melody|score|voices?|says|speaks|whispers|hums?|echo(?:es)?|ambien(?:t|ce))\b`)
	h3SaysTag    = regexp.MustCompile(`(?i)\bsays:\s*<d>`)
	h3ValidTag   = regexp.MustCompile(`(?i)\(S\d+(?:,S\d+)*\)\s*says:\s*<d>`)
	h3DoubleSays = regexp.MustCompile(`(?i)\bsays\b[^.<\n]{1,60}\(S\d+(?:,S\d+)*\)\s*says:\s*<d>`)
)

func wantsCut(theme string) bool {
	return !oneTakeAsk.MatchString(theme) && cutAsk.MatchString(theme)
}

// shots is the most shots the clip may hold. Any clip opening on a picture stays one continuous
// take unless its plan or an explicit cut request asks for cuts, avoiding jarring jump-cuts and
// identity drift on image-to-video and extend clips.
func (b Brief) shots() int {
	if oneTakeAsk.MatchString(b.Theme) {
		return 1
	}
	for _, m := range b.Modifiers {
		if oneTakeAsk.MatchString(m) {
			return 1
		}
	}
	shots := Shots(b.clipSeconds())
	switch {
	case b.Closing != nil:
		return 1
	case b.Plan != nil:
		return min(shots, max(1, b.Plan.Shots))
	case b.Opening != nil && !wantsCut(b.Theme):
		return 1
	}
	return shots
}

// Instruction assembles the motion writer's system prompt.
func (b Brief) Instruction() string {
	var parts []string
	add := func(text string) { parts = append(parts, text) }
	seconds := b.clipSeconds()
	length := strconv.FormatFloat(seconds, 'f', -1, 64)
	h3 := b.Family == H3Family
	opening := "the opening image"
	switch {
	case b.Opening == nil:
		opening = "the opening scene"
		add("You direct a short video clip for the video model " + b.Model + ". It receives only your prompt, with no image, so the prompt sets up the opening scene below in full (who is there, the place, the light and the style) before anything moves. Write that prompt.")
		add("The opening scene below is where the clip begins. Keep everything it establishes; everything that happens grows out of it.")
	case b.Closing != nil:
		add("You direct a short video clip for the video model " + b.Model + ". It receives the opening image as the clip's first frame, the closing image as its last frame and your prompt, nothing else. Write that prompt.")
		add("The clip travels from the opening image to the closing image: make whatever differs between them happen on screen as one natural, continuous action, and end exactly on the closing image.")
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
		case strings.TrimSpace(item.Caption) != "":
			add("You can't see the image, but its caption, tags and source prompt below say what it shows. First pick out who and what is in it, the setting, the props within reach, the light, the shot size and angle, and the style (photographic, 3D, anime, painting). Everything that happens grows out of those.")
		case strings.TrimSpace(item.Prompt) != "":
			add("You can't see the image, but its source prompt below says what it shows. First pick out who and what is in it, the setting, the props within reach, the light, the framing and the style. Everything that happens grows out of those.")
		default:
			add("You can't see the image: use only what its title and notes below establish.")
		}
	}
	add("Name each person, animal or object by how it looks (\"the woman in the red wool coat\", \"the tabby cat\"), never \"the subject\". Keep everyone's identity, face, build, proportions, silhouette and outfit, the place, the style and the light consistent in every shot unless the theme or request changes them.")
	add("Write moving footage, never a photograph: a photographic style is live-action footage, and nobody holds a pose for a picture. Leave out \"photo\", \"photograph\", \"portrait\" and \"still\".")
	if b.Opening != nil {
		add("Preserve every distinctive physical trait, proportion, and silhouette established in the opening image—including stylized, exaggerated, or unusual builds—without normalizing or shrinking them toward an average figure as the subject moves. Mention any distinctive build or proportions explicitly in the opening anchor so the video model holds them steady through motion.")
		add("Match the emotional register of the opening image unless the theme or request changes it, keeping the subject's gaze grounded in what they are doing rather than playing to the camera.")
	}
	add("Build " + b.beats(seconds) + " grounded in " + opening + "—real movement or purposeful interaction with objects in reach, adapted to the person, setting and any context below—rather than idle breathing/blinking, posing for the lens, or crammed skits. Use only what is in view or belongs in this location, and never invent a new person unless asked.")
	add("Flow immediately out of the opening frame with crisp real-time pacing—no frozen start and no trailing dead air—and carry the motion cleanly to the end.")
	add("Keep the entire frame alive, never a frozen backdrop behind one moving person: include natural environmental and background motion suited to the setting (wind in hair, clothing or foliage, shifting water, drifting clouds, passing light, dust, steam, distant people or traffic, or camera parallax) and never write that the background remains still.")
	if p := b.Plan; p != nil && p.Story != "" {
		add("Shape this clip as a " + p.Story + ". Cast " + opening + "'s own people, place and props in that shape; it decides how the clip develops, never who or what is in it.")
	}
	if p := b.Plan; p != nil && p.Tone != "" {
		add("Play it as " + p.Tone + ", in the performance, the pacing and the sound, keeping " + opening + "'s medium, look and light.")
	}
	shots := b.shots()
	if b.Plan != nil && seconds < LongSeconds {
		add(b.budget(seconds))
	}
	if seconds >= LongSeconds {
		least, most := Beats(seconds)
		add(fmt.Sprintf("This is a long clip, a whole scene rather than a moment: give it %d to %d beats that build on one another (establish, a want, an obstacle, an escalation, a turn, a closing button), about one every 3 to 5 seconds, each a new visible event rather than more of the last. It is made in stretches, so keep every person's look and outfit, the place and the light the same throughout, name them again in the same words after each cut, and keep each spoken line inside one shot.", least, most))
	}
	switch {
	case shots == 1:
		add(fmt.Sprintf("The clip lasts %s seconds: one continuous take, its action carrying continuously through the full %s seconds.", length, length))
	case seconds >= LongSeconds:
		add(fmt.Sprintf("The clip lasts %s seconds: structure it across %d to %d distinct sequential shots (at most %d shots) that advance through the scene's beats—never one static continuous take and never repeating the same action. The first shot opens on %s exactly as it is, every shot lasts at least 3 seconds and advances to the next clear beat or development, and the motion carries cleanly to the end of the %s seconds.", length, max(2, shots-2), shots, shots, opening, length))
	case b.Plan != nil:
		add(fmt.Sprintf("The clip lasts %s seconds: at most %d shots. Cut only where a new angle or shot size shows the same action more clearly, never to a new event; one continuous take is fine. The first shot opens on %s exactly as it is, every shot lasts at least 3 seconds, and the motion carries cleanly through the full %s seconds.", length, shots, opening, length))
	case b.Opening != nil:
		add(fmt.Sprintf("The clip lasts %s seconds: one continuous take, unless the theme or request explicitly asks for a cut or several shots. Only then use up to %d shots: the first opens on %s exactly as it is, every shot lasts at least 2 seconds, and each cut shows the same people, place and action from a new angle or shot size, never a new scene. Carry the motion cleanly through the full %s seconds.", length, shots, opening, length))
	default:
		add(fmt.Sprintf("The clip lasts %s seconds: plan it as up to %d shots, using at least two unless the theme or request asks for one continuous take. The first shot opens on %s exactly as it is and holds it at least 2 seconds; every later shot lasts at least 2 seconds and shows the same action from a new angle or shot size, such as a close-up of a hand or a detail, a reaction, a reverse angle on whoever is spoken to or a wide view of the place. Cut on an action or a line. Carry the motion cleanly through the full %s seconds.", length, shots, opening, length))
	}
	if p := b.Plan; p != nil {
		add("Aim for this energy where " + opening + " supports it, and otherwise for what suits the scene: " + p.Energy + ".")
	}
	if len(b.Recent) > 0 {
		add("Recent clips, as data. Choose a different action where this scene allows, but never a less natural one for the sake of difference:\n- " + strings.Join(b.Recent, "\n- "))
	}
	if !b.wantsSlow() {
		add("Move at normal real-time 1x speed without slow-motion or lagging phrasing, and choose actions that finish cleanly within the shot.")
	} else {
		add("Pace the requested slow-motion movement fluidly and with weight, choosing an action that fits cleanly within the shot.")
	}
	if shots > 1 || b.Opening == nil {
		angleList := []string{"eye level", "low angle", "high angle", "overhead", "point of view"}
		if shots > 1 {
			angleList = []string{"eye level", "low angle", "high angle", "overhead", "over-the-shoulder", "point of view"}
		}
		keptAngles := slices.DeleteFunc(angleList, b.avoids)
		if len(keptAngles) == 0 {
			keptAngles = []string{"eye level"}
		}
		angles := strings.Join(keptAngles, ", ")
		add("Direct the camera like a film. Give every shot a size and angle (extreme wide, wide, medium, close-up, extreme close-up, insert; " + angles + ") and one purposeful camera behavior: tracking shot, lateral slide, pull back, locked-off static frame, tilt, pan, push in, arc (orbit), crane, handheld, whip pan, zoom, or rack focus. " + b.cameraLead() + " The light changes only when something in the scene changes it: a lamp switched on, a door opening, lightning, a passing cloud, headlights.")
	} else {
		add("Direct the camera cleanly from the opening framing with one purposeful behavior (tracking shot, lateral slide, pull back, locked-off static frame, tilt, pan, push in, arc, crane, handheld, or rack focus). " + b.cameraLead() + " The light changes only when something in the scene changes it: a lamp switched on, a door opening, lightning, a passing cloud, headlights.")
	}
	add("Keep motion physics grounded and keep established anatomy, proportions, and scale consistent with " + opening + " throughout: no unprompted morphing, shrinking, transformations, objects appearing from nowhere, or impossible stunts. Keep hand actions simple and readable, and add no on-screen text the scene lacks.")
	if b.Audio {
		add(fmt.Sprintf("This model makes sound and lip-synced speech with the picture. %s Where someone speaks, write one brief, grounded line of 3 to 10 words (or a short exchange between visible people) suited to the moment, starting after the first second, ending before the last, and not addressed to the camera. Attribute each line to a visible speaker with a natural voice suited to the person and setting (naming an accent only when implied). Use at most two speakers and about %d spoken words total. Describe the room ambience and physical sounds of each action; leave out music unless requested.", b.speechRule(), Speech(seconds)))
	} else {
		add("This model makes no sound: describe only what is seen, with no quoted dialogue, sound or music, and show anyone talking by their lips and gestures.")
	}
	if h3 {
		firstFrame, shotOne := " Studio adds H3's first-frame line itself, so don't write it.", "a brief anchor to <Picture 1> in one short clause (style, who is there, and any distinctive build or silhouette traits that must stay consistent, e.g. \"[Shot 1] Live-action, medium shot of the woman in the red coat shown in <Picture 1>.\")—do not re-describe routine outfit, hair, room, or lighting details—then immediately describe the motion"
		if b.Opening == nil {
			firstFrame, shotOne = "", "the style and the opening composition in full (\"[Shot 1] Live-action, cinematic, a medium shot of a woman in a red coat on a rainy platform ...\")"
		}
		if b.Closing != nil {
			shotOne += ", and end it on the composition <Picture 2> shows"
		}
		later := "It is one shot, so write no later shot markers or cuts."
		if shots > 1 {
			later = fmt.Sprintf(`Begin each later shot with its number and its cut time in MM:SS.mmm, strictly increasing and inside the %s seconds: "[Shot 2] At %s, the camera cuts to a close-up of ...".`, length, h3CutTime(seconds))
		}
		add(fmt.Sprintf(`Write in MiniMax H3's own format: the sections below in this order, each label followed by a colon and its text on the same line, with a blank line between them.%s
integrated_multimodal_description: the timeline, in the present tense. Begin with "[Shot 1]", %s. %s Write each camera move as a clear action (mentioning amplitude or speed only where it matters; use "at slow speed" only when slow motion is requested): "the camera tracks right alongside her". Only where someone speaks, mark each speaker with a stable ID right after the phrase that first introduces them and their voice, then exactly one "says:" and the words in <d> tags after a language tag: the old fisherman with a gravelly, steady voice (S1) says: <d>[English] Tide's turning.</d> Inside <d> put only the language tag and the words, ending with one period, question mark or exclamation mark; keep the delivery outside.
overall_soundscape: one to four sentences of ambience, the sounds of the actions and non-verbal human sounds, without dialogue.
non_diegetic_music: N/A, unless the theme or request asks for music or a score; only then one to three sentences of its instruments, tempo and dynamics, without mood words.`, firstFrame, shotOne, later))
	} else {
		cuts := ""
		if shots > 1 {
			secondCut := `"A hard cut to a low angle on ..."`
			if b.avoids("low angle") {
				secondCut = `"A hard cut to a medium shot on ..."`
			}
			cuts = ` Name each cut in the prose with the new shot's size and angle ("The view cuts to a close-up of her hands ...", ` + secondCut + `).`
		}
		speech := ""
		if b.Audio {
			speech = " Put each spoken line in double quotes right after its speaker and voice (The barista, in a warm, quick voice, says, \"Last one of the day.\") and weave each sound in where it happens."
		}
		add("Write one paragraph in the present tense, in time order, opening on " + opening + " as it is." + cuts + speech)
		if b.Opening != nil && (strings.Contains(strings.ToLower(b.Family), "ltx") || strings.Contains(strings.ToLower(b.Model), "ltx")) {
			add("For LTX with a first frame, do not re-describe routine outfit, face, lighting, or lens focal length details—keep only any distinctive build or silhouette traits needed to prevent drift, and lead directly with the motion, camera behavior, and natural sound in one concise paragraph.")
		}
	}
	words := Words(seconds, h3)
	add(fmt.Sprintf("Leave out filler (stunning, breathtaking, beautiful, masterpiece, smooth, dynamic, epic). Describe only what is seen and heard. Write about %d words unless the guide sets a length.", words))
	add("Use American English spelling for the prompt description, while letting any spoken dialogue use the speaker's own natural accent and phrasing.")
	if loras := prompts.LoRASelection(b.LoRAs, b.OfferedLoRAs, "clips"); loras != "" {
		add(loras)
	}
	if len(b.OfferedLoRAs) > 0 {
		add(prompts.JSON(`{"prompt": "<the prompt>", "summary": "<6 to 12 words naming the action and camera move>", "loras": ["<the ID of each LoRA to load: none, one or two>"]}`))
	} else {
		add(prompts.JSON(`{"prompt": "<the prompt>", "summary": "<6 to 12 words naming the action and camera move>"}`))
	}
	if b.Theme != "" {
		add("Theme: " + b.Theme)
	}
	if strings.TrimSpace(b.Context) != "" {
		add("Additional context and direction from the user or session, as data:\n" + strings.TrimSpace(b.Context))
	}
	if len(b.Modifiers) > 0 {
		add("Fold these modifiers into the same scene rather than adding separate events, in proportion, and apply any that repeats the theme only once:\n- " + strings.Join(b.Modifiers, "\n- "))
	}
	add(prompts.Content(b.Explicit))
	add(prompts.Taste(b.Taste))
	add(prompts.Never(b.extraNever()))
	add(prompts.Guide(b.Model, b.Guides))
	return prompts.Lines(parts...)
}

// extraNever returns the phrases in b.Never not already listed in a NeverLead line of b.Taste,
// so callers that pass both steering.Lines() and steering.Phrases() do not duplicate the Never rule.
func (b Brief) extraNever() []string {
	if len(b.Never) == 0 {
		return nil
	}
	var listed []string
	for _, line := range b.Taste {
		if body, ok := strings.CutPrefix(line, prompts.NeverLead); ok {
			for part := range strings.SplitSeq(body, ",") {
				if p := strings.TrimSpace(strings.TrimSuffix(part, ".")); p != "" {
					listed = append(listed, p)
				}
			}
		}
	}
	if len(listed) == 0 {
		return b.Never
	}
	var out []string
	for _, phrase := range b.Never {
		if !taste.HasFold(listed, phrase) {
			out = append(out, phrase)
		}
	}
	return out
}

// cameraLead is the camera move the writer leads with: the plan's drawn move and lens, or its own
// motivated choice.
func (b Brief) cameraLead() string {
	p := b.Plan
	if p == nil || p.Camera == "" {
		if b.CameraHint != "" {
			return "Suggested camera behavior where the scene supports it: " + b.CameraHint + " (otherwise choose whatever fits the action best)."
		}
		return "Prefer a motivated camera behavior that fits the action."
	}
	lead := "This clip's lead camera move is " + p.Camera + ": build the main shot around it, timed to the action that motivates it and described by what it does to the view of the subject, and choose another move only where this scene makes it impossible."
	if p.Lens != "" && b.Opening == nil {
		lead += " Shoot it through " + p.Lens + ", named once in the prompt."
	}
	return lead
}

// speechRule says when the clip has speech: a plan's drawn line (only between visible people), or
// none; solo self-talk is never used unless explicitly requested.
func (b Brief) speechRule() string {
	const never = "NEVER make a lone person talk, mutter, or whisper to themselves, to objects, or to empty air, and NEVER invent an off-screen voice replying or a person 'just out of frame'."
	p := b.Plan
	switch {
	case p == nil:
		return "Write no speech unless two or more people are visibly present in frame together in conversation, or the theme or user's explicit request asks for someone to speak: " + never + " With fewer than two visible people (unless explicitly asked for speech), use no dialogue at all."
	case p.Speech == "":
		return "This clip has no dialogue unless the theme or request asks for it: carry it on performance and sound. " + never
	}
	return "This clip may include speech only if two or more people are visibly in frame together (or a phone/radio is clearly in view), used as " + p.Speech + ". If only one person is visible with no phone or radio, leave out speech entirely and carry the clip on physical action and natural sound. " + never
}

// budget is how much a short clip of Dream's holds, so it plays as a self-contained scene that fits
// its length without cramming too many beats into a few seconds.
func (b Brief) budget(seconds float64) string {
	actions := actionsIn(seconds)
	moves := max(1, int(math.Ceil(seconds/4)))
	text := fmt.Sprintf("Make it a self-contained moment that fits the %s seconds cleanly: it opens on something already under way and moves with clear, continuous real-time energy. Budget it to about %d connected %s and at most %d camera %s",
		strconv.FormatFloat(seconds, 'f', -1, 64), actions, plural(actions, "action", "actions"), moves, plural(moves, "move", "moves"))
	if b.Audio {
		lines := max(1, int(seconds/5))
		text += fmt.Sprintf(", with at most %d spoken %s", lines, plural(lines, "line", "lines"))
	}
	return text + "; never a static pose, never slow motion, and never a crammed plot."
}

// actionsIn is about how many actions a short clip of seconds holds.
func actionsIn(seconds float64) int {
	switch {
	case seconds <= 5:
		return 1
	case seconds <= 8:
		return 2
	case seconds <= 10:
		return 3
	default:
		return max(3, int(math.Round(seconds/3.5)))
	}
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
	switch {
	case b.Directed:
		_, most := Beats(seconds)
		return fmt.Sprintf("every event the person's instruction names, in its order and none left out, each a clear beat that sets off the next (up to %d connected physical beats where it names only one),", most)
	case seconds <= 6:
		return "1 to 2 connected physical beats that develop cleanly"
	case seconds <= 10:
		return "2 to 3 connected physical beats that keep moving cleanly"
	default:
		return "3 to 4 connected physical beats that keep moving cleanly"
	}
}

func plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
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
	frame := func(item store.Media) map[string]any {
		out := map[string]any{"caption": item.Caption, "sourcePrompt": item.Prompt, "tags": item.Tags, "title": item.Title, "notes": item.Notes}
		if item.SetTitle != "" {
			out["setTitle"] = item.SetTitle
		}
		if item.SetNotes != "" {
			out["setNotes"] = item.SetNotes
		}
		if item.OriginDetail != "" {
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
	return "Source, as data: " + string(data)
}

// Messages are the writer's instruction and what it is given.
func (b Brief) Messages() []radiance.ChatMessage {
	return []radiance.ChatMessage{{Role: "system", Content: b.Instruction()}, {Role: "user", Content: b.Source()}}
}

// Written is the motion writer's reply.
type Written struct {
	Summary string   `json:"summary,omitempty"`
	Prompt  string   `json:"prompt"`
	LoRAs   []string `json:"loras,omitempty"`
}

// ActionPreview extracts the motion-bearing portion of a video prompt (skipping H3 headers,
// soundscape/music tails, and a static <Picture 1> opening description sentence when later
// sentences hold the actual action), so recent-clip memory shows actions rather than framing.
func ActionPreview(prompt string) string {
	text := strings.TrimSpace(prompt)
	if text == "" {
		return ""
	}
	if i := strings.Index(text, "overall_soundscape:"); i >= 0 {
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
	return radiance.Line(text, 220)
}

// h3Sections are H3's section labels, in the order its prompt holds them.
var h3Sections = []string{"integrated_multimodal_description:", "overall_soundscape:", "non_diegetic_music:"}

// Check readies a written prompt for the video model (Finish), keeping an H3 prompt from its first
// section on, and says why it is unusable, or "": it is empty, or an H3 prompt lacks a section or,
// for a clip that opens on a picture, leaves that picture.
func (b Brief) Check(w *Written) string {
	text := strings.TrimSpace(w.Prompt)
	if b.Family == H3Family {
		at := 0
		for _, label := range h3Sections {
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
		description, _, _ := strings.Cut(text, h3Sections[1])
		if b.Opening != nil && !strings.Contains(description, "<Picture 1>") {
			return "Your integrated_multimodal_description never names <Picture 1>; open [Shot 1] on what <Picture 1> shows."
		}
		if b.Opening != nil && b.shots() == 1 && strings.Contains(description, "[Shot 2]") {
			return "Your prompt cuts to [Shot 2], but the clip is one continuous take; write it all as [Shot 1], without cuts."
		}
		if b.Opening != nil && b.Closing != nil && !strings.Contains(description, "<Picture 2>") {
			return "Your integrated_multimodal_description never names <Picture 2>; end [Shot 1] on what <Picture 2> shows."
		}
		if b.Seconds >= LongSeconds && b.shots() > 1 && !strings.Contains(description, "[Shot 2]") {
			return "This is a long clip and must progress across multiple sequential shots; add later [Shot 2], [Shot 3], ... cuts that advance the scene rather than one continuous take."
		}
		if h3DoubleSays.MatchString(description) {
			return `Your prompt repeats "says" around a speaker ID; write the speaker, voice, "(S1)", then a single "says: <d>[English] ...</d>".`
		}
		if len(h3SaysTag.FindAllStringIndex(description, -1)) > len(h3ValidTag.FindAllStringIndex(description, -1)) {
			return `Your prompt has "says: <d>" without a speaker ID immediately before it; mark each speaker as "(S1) says: <d>[English] ...</d>".`
		}
	}
	if b.Opening != nil && b.shots() == 1 && proseCut.MatchString(text) {
		return "Your prompt introduces a camera cut or over-the-shoulder angle, but this clip is one continuous take; rewrite it as one unbroken shot with no cuts."
	}
	if !offscreenRef.MatchString(b.Theme) && offscreenRef.MatchString(text) {
		return "Your prompt invents an off-screen voice; keep speech only between people visibly in frame, or use natural sound with no dialogue."
	}
	if slow := b.unaskedSlow(text); len(slow) > 0 {
		return "Your prompt says " + strings.Join(slow, ", ") + ", but normal real-time speed and live motion are wanted; rewrite without those words, with the motion at crisp, natural 1x speed and active movement throughout the frame."
	}
	if len(b.Never) > 0 {
		descriptive := h3.Descriptive(text)
		var forbidden []string
		for _, phrase := range b.Never {
			if taste.Mentions(descriptive, phrase) {
				forbidden = append(forbidden, `"`+phrase+`"`)
			}
		}
		if len(forbidden) > 0 {
			return "Your prompt includes " + strings.Join(forbidden, ", ") + ", which the person's taste says never to include; rewrite it without them."
		}
	}
	if w.Prompt = b.Finish(text); w.Prompt == "" {
		return "Your reply had no prompt."
	}
	return ""
}

// avoids reports whether option matches a phrase the person's taste dislikes or never includes.
func (b Brief) avoids(option string) bool {
	key := taste.Key(option)
	if key == "" {
		return false
	}
	for _, phrase := range b.Never {
		if taste.Mentions(option, phrase) || taste.Mentions(phrase, option) {
			return true
		}
	}
	for _, line := range b.Taste {
		for _, prefix := range []string{"Less of: ", "What they dislike: ", prompts.NeverLead} {
			body, ok := strings.CutPrefix(line, prefix)
			if !ok {
				continue
			}
			if prefix == "What they dislike: " {
				if taste.Mentions(body, option) || strings.Contains(" "+taste.Key(body)+" ", " "+key+" ") {
					return true
				}
				continue
			}
			for part := range strings.SplitSeq(body, ",") {
				part = strings.TrimSpace(strings.TrimSuffix(part, "."))
				if part != "" && (taste.Mentions(option, part) || taste.Mentions(part, option)) {
					return true
				}
			}
		}
	}
	return false
}

// cue is a phrase found in a text, with its clause up to it; a phrase listed after another shares
// that one's.
type cue struct{ phrase, lead string }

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
		out, end = append(out, cue{strings.ToLower(text[at[0]:at[1]]), lead}), at[1]
	}
	return out
}

// requested are re's phrases the clip's theme, with the person's instruction, or its modifiers ask
// for, leaving out those they rule out ("no slow motion"). Context is only background: a chat or
// brief that mentions slowness doesn't ask for it.
func (b Brief) requested(re *regexp.Regexp) []string {
	var out []string
	for _, text := range append([]string{b.Theme}, b.Modifiers...) {
		for _, c := range cues(re, text) {
			if !ruledOut.MatchString(c.lead) {
				out = append(out, c.phrase)
			}
		}
	}
	return out
}

func (b Brief) wantsSlow() bool { return len(b.requested(slowAsk)) > 0 }

// unaskedSlow quotes the slow or frozen wording of a written prompt's action that the request
// doesn't use itself; speech and sound may be slow.
func (b Brief) unaskedSlow(prompt string) []string {
	if b.wantsSlow() {
		return nil
	}
	// Finish drops quotes around the whole prompt, which are no speech.
	action, _, _ := strings.Cut(b.Finish(prompt), h3Sections[1])
	stem := func(phrase string) string { return strings.TrimSuffix(strings.TrimSuffix(phrase, "ing"), "s") }
	asked := map[string]bool{}
	for _, phrase := range b.requested(slowCue) {
		asked[stem(phrase)] = true
	}
	var out []string
	for _, c := range cues(slowCue, spoken.ReplaceAllString(action, ".")) {
		if quoted := `"` + c.phrase + `"`; !asked[stem(c.phrase)] && !heard.MatchString(c.lead) && !slices.Contains(out, quoted) {
			out = append(out, quoted)
		}
	}
	return out
}

// Finish readies the writer's reply for the video model: it drops enclosing quotes and leads an
// H3 prompt with the first-frame line, since H3 reads the opening image as <Picture 1> only then.
func (b Brief) Finish(reply string) string {
	text := strings.TrimSpace(reply)
	if strings.Count(text, `"`) == 2 && strings.HasPrefix(text, `"`) && strings.HasSuffix(text, `"`) {
		// Only enclosing quotes go: a prompt may end on a quoted line.
		text = strings.TrimSpace(text[1 : len(text)-1])
	}
	if b.Family != H3Family || b.Opening == nil || text == "" {
		return text
	}
	return H3FirstFrame + "\n\n" + strings.TrimSpace(strings.TrimPrefix(text, H3FirstFrame))
}

// Unwritten is the prompt of an H3 clip that opens on a picture while no writer has written one:
// its source's prompt up to any cut or sound, as one take that continues from the picture.
func Unwritten(prompt string) string {
	prompt, _, _ = strings.Cut(prompt, "[Shot 2]")
	prompt, _, _ = strings.Cut(prompt, h3Sections[1])
	scene := strings.Join(strings.Fields(h3.Descriptive(prompt)), " ")
	return H3FirstFrame + "\n\n" + h3Sections[0] + " [Shot 1] Continuing directly from <Picture 1> in one continuous take, " + scene
}
