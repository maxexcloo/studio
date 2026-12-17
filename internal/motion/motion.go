// Package motion writes a video model's motion prompt: a short scene with intent, shot like a
// film, in the model's own format. Chat's Animate and Dream's clips share it.
package motion

import (
	"cmp"
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/h3"
	"github.com/maxexcloo/studio/internal/plugin"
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
	// Theme decides what happens; Modifiers fold into it and Guides are the model's prompting guides.
	Theme             string
	Modifiers, Guides []string
	// Opening is the picture the clip starts from: an image, or a clip it continues from its last
	// frame; Closing is the picture it ends on, if any. Without an opening picture the model
	// receives only the prompt, and Scene is what the clip opens on.
	Opening, Closing *store.Media
	Scene            string
	// Plan, which Dream sets, fixes the clip's energy, shots, camera, event and tone so its clips
	// vary; Recent are earlier clips' prompts it should differ from.
	Plan   *Plan
	Recent []string
}

// Plan is a clip's variety slot: each part is what the writer is told.
type Plan struct {
	Energy string `json:"energy"`
	Shots  int    `json:"shots"`
	Camera string `json:"camera"`
	Event  string `json:"event"`
	Tone   string `json:"tone"`
}

// clipSeconds is the clip length the writer plans for, a typical one when the model's is unknown.
func (b Brief) clipSeconds() float64 { return cmp.Or(b.Seconds, 5) }

// Shots is how many shots a clip of seconds holds, each at least about 2.5 seconds.
func Shots(seconds float64) int { return max(1, min(4, int(seconds/2.5))) }

// Words is how long a motion prompt for a clip of seconds runs, unless its guide says; H3's
// sectioned timeline runs longer than a paragraph.
func Words(seconds float64, h3 bool) int {
	if h3 {
		return min(280, int(90+20*seconds))
	}
	return min(200, int(50+15*seconds))
}

// Speech is the most words a clip of seconds can speak and still leave room for action.
func Speech(seconds float64) int { return max(4, int(2*seconds)) }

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
			add("This continues an existing clip: its last frame is the opening image, and the clip so far was made from the source prompt below. Don't replay it. Move the scene on with what happens next (a consequence, a reply, a reveal or an escalation), and pick up the camera where it ended.")
		}
		switch {
		case strings.TrimSpace(item.Caption) != "":
			add("You can't see the image, but its caption, tags and source prompt below say what it shows. First pick out who and what is in it, the setting, the props within reach, the light, the shot size and angle, and the style (photographic, 3D, anime, painting). Everything that happens grows out of those.")
		case strings.TrimSpace(item.Prompt) != "":
			add("You can't see the image, but its source prompt below says what it shows. First pick out who and what is in it, the setting, the props within reach, the light, the framing and the style. Everything that happens grows out of those.")
		default:
			add("You can't see the image: use only what its title and notes below establish.")
		}
	}
	add("Name each person, animal or object by how it looks (\"the woman in the red wool coat\", \"the tabby cat\"), never \"the subject\". Keep everyone's identity, face, build and outfit, the place, the style and the light consistent in every shot unless the theme or request changes them.")
	add("Write moving footage, never a photograph: a photographic style is live-action footage, and nobody holds a pose for a picture. Leave out \"photo\", \"photograph\", \"portrait\" and \"still\".")
	add("Make it a small scene with intent, not a moving photograph: the setup " + opening + " already shows, an action or turn, and a beat it ends on (a reaction, a reveal, a punchline or a consequence). Find the action in what is particular to this scene: something done with the setting, a prop or another person or animal in frame, a reaction to a sound or movement, or a small surprise the place makes plausible. A new person enters only when the theme or request asks for one, from out of frame or through a door. Leave out idle motion (breathing, swaying, blinking, hair in the wind), smiling or looking into the lens and stock gestures, unless asked.")
	add("Before writing, decide what is visibly different in the last frame from the first: an object moved, used or broken, a door or box open, someone turned, arrived or gone, a reaction on a face. Make the clip the action that causes it, and end the last shot held on that change, never mid-motion or on a slow drift.")
	shots := Shots(seconds)
	if b.Plan != nil {
		shots = min(shots, max(1, b.Plan.Shots))
	}
	if b.Closing != nil {
		shots = 1
	}
	switch {
	case shots == 1 && b.Plan != nil:
		add(fmt.Sprintf("The clip lasts %s seconds: one continuous take, with a single beat that lands by about %.1f seconds.", length, math.Round(seconds*7)/10))
	case shots == 1:
		add(fmt.Sprintf("The clip lasts %s seconds: one shot carried by a strong, motivated camera move, with a single beat that lands by about %.1f seconds.", length, math.Round(seconds*7)/10))
	case b.Plan != nil:
		add(fmt.Sprintf("The clip lasts %s seconds: plan it as %d shots, cutting on the action to a new angle or shot size. The first shot opens on %s exactly as it is; every later shot lasts at least 2 seconds and carries the same action on. Let the last beat land by about %.1f seconds.", length, shots, opening, math.Round(seconds*8)/10))
	default:
		add(fmt.Sprintf("The clip lasts %s seconds: plan it as up to %d shots, using at least two unless the theme or request asks for one continuous take. The first shot opens on %s exactly as it is and holds it at least 2 seconds; every later shot lasts at least 2 seconds and adds something new, such as a close-up of a hand or a detail, a reaction, a reverse angle on whoever is spoken to, a wide reveal of the place or a point of view. Cut on an action or a line. Let the last beat land by about %.1f seconds.", length, shots, opening, math.Round(seconds*8)/10))
	}
	if p := b.Plan; p != nil {
		add("This clip's plan, which sets what kind of clip it is where " + opening + " supports it: energy " + p.Energy + "; event " + p.Event + "; tone " + p.Tone + "; camera " + p.Camera + ", used only where it reveals or follows the action, otherwise keep the viewpoint steady. Where " + opening + " lacks what the event needs (a second person, a prop, room to move), choose the nearest event it does hold rather than adding it; start a fast or full-body action only from a pose and place that can launch it, otherwise build to the plan's energy from what the subject is doing.")
	}
	if len(b.Recent) > 0 {
		add("Recent clips, as data. Choose a different action, event, camera path and spoken line, even under new names:\n- " + strings.Join(b.Recent, "\n- "))
	}
	add("Everything moves at real-time speed and each action finishes within its shot: leave out what takes longer (crossing a large room, changing clothes, a long chain of tasks).")
	add("Direct the camera like a film. Give every shot a size and angle (extreme wide, wide, medium, close-up, extreme close-up, insert; eye level, low angle, high angle, overhead, over-the-shoulder, point of view) and one camera behavior with its speed: static, push in or dolly in, pull out, truck, pan, tilt, tracking shot, arc (orbit), crane, handheld, whip pan, zoom or rack focus. Motivate each move (track a runner, push in on a reaction, whip pan to a sound, rack focus from the foreground to a face, pull out to reveal the place) and vary them between shots. The light changes only when something in the scene changes it: a lamp switched on, a door opening, lightning, a passing cloud, headlights.")
	add("Keep physics, anatomy and scale believable unless the style is stylized and the theme or request wants it: no transformations, objects appearing from nowhere or impossible stunts. Keep hand actions simple and readable, and add no on-screen text the scene lacks.")
	if b.Audio {
		add(fmt.Sprintf("This model makes sound and lip-synced speech with the picture. When a person (or a talking character in a stylized scene) is in the frame and the moment suits it, give them dialogue: one or two short, natural lines of 3 to 12 words that fit who they are and this moment, said to someone in or just out of frame rather than to the camera. Attribute each line to a visible speaker named by their look, with their voice (age, pitch, accent or delivery), in the shot where they speak, with their lips moving. Use at most two speakers and about %d spoken words in all. With no person in frame, use no dialogue. Then give the place's ambience and the sound each action makes as it happens (footsteps, a door, a cup set down), and music only when the scene has a source for it or the theme calls for a score.", Speech(seconds)))
	} else {
		add("This model makes no sound: describe only what is seen, with no quoted dialogue, sound or music, and show anyone talking by their lips and gestures.")
	}
	if h3 {
		firstFrame, shotOne := " Studio adds H3's first-frame line itself, so don't write it.", "the style and the opening composition as <Picture 1> shows it (\"[Shot 1] Live-action, cinematic, a medium shot of the woman in the red coat shown in <Picture 1> ...\")"
		if b.Opening == nil {
			firstFrame, shotOne = "", "the style and the opening composition in full (\"[Shot 1] Live-action, cinematic, a medium shot of a woman in a red coat on a rainy platform ...\")"
		}
		add(fmt.Sprintf(`Write in MiniMax H3's own format: the sections below in this order, each label followed by a colon and its text on the same line, with a blank line between them.%s
integrated_multimodal_description: the timeline, in the present tense. Begin with "[Shot 1]", %s, then the action. Begin each later shot with its number and its cut time in MM:SS.mmm, strictly increasing and inside the %s seconds: "[Shot 2] At %s, the camera cuts to a close-up of ...". Write each camera move as an action, with "with small amplitude" or "with large amplitude" and "at slow speed" or "at fast speed" where they matter: "the camera pushes in with small amplitude at slow speed toward her hands". Mark each speaker with a stable ID right after the phrase that first introduces them and their voice, then exactly one "says:" and the words in <d> tags after a language tag: the old fisherman with a gravelly, slow voice (S1) says: <d>[English] Tide's turning.</d> Inside <d> put only the language tag and the words, ending with one period, question mark or exclamation mark; keep the delivery outside.
overall_soundscape: one to four sentences of ambience, the sounds of the actions and non-verbal human sounds, without dialogue.
non_diegetic_music: one to three sentences of the score's instruments, tempo and dynamics, without mood words, or N/A when there is none.`, firstFrame, shotOne, length, h3CutTime(seconds)))
	} else {
		cuts := ""
		if shots > 1 {
			cuts = " Name each cut in the prose with the new shot's size and angle (\"The view cuts to a close-up of her hands ...\", \"A hard cut to a low angle on ...\")."
		}
		speech := ""
		if b.Audio {
			speech = " Put each spoken line in double quotes right after its speaker and voice (The barista, in a warm, quick voice, says, \"Last one of the day.\") and weave each sound in where it happens."
		}
		add("Write one paragraph in the present tense, in time order, opening on " + opening + " as it is." + cuts + speech)
	}
	add(fmt.Sprintf("Leave out filler (stunning, breathtaking, beautiful, masterpiece, smooth, dynamic, epic). Describe only what is seen and heard. Write about %d words unless the guide sets a length.", Words(seconds, h3)))
	add(plugin.AmericanEnglish)
	add(`Reply with JSON only: {"prompt": "<the prompt>"}.`)
	if b.Theme != "" {
		add("Theme: " + b.Theme)
	}
	if len(b.Modifiers) > 0 {
		add("Fold these modifiers into the same scene rather than adding separate events, in proportion, and apply any that repeats the theme only once:\n- " + strings.Join(b.Modifiers, "\n- "))
	}
	for _, guide := range b.Guides {
		add("Prompting guide: " + guide)
	}
	return strings.Join(parts, "\n")
}

// h3CutTime is an example cut time for a clip of seconds, in H3's MM:SS.mmm, about two fifths in.
func h3CutTime(seconds float64) string {
	at := max(2, math.Round(seconds*0.8)/2)
	return fmt.Sprintf("00:%06.3f", at)
}

// Source is what the writer knows of the clip's frames or opening scene, as data.
func (b Brief) Source() string {
	frame := func(item store.Media) map[string]any {
		return map[string]any{"caption": item.Caption, "sourcePrompt": item.Prompt, "tags": item.Tags, "title": item.Title, "notes": item.Notes}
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
	Prompt string `json:"prompt"`
}

// h3Sections are H3's section labels, in the order its prompt holds them.
var h3Sections = []string{"integrated_multimodal_description:", "overall_soundscape:", "non_diegetic_music:"}

// Check readies a written prompt for the video model (Finish), keeping an H3 prompt from its first
// section on, and says why it is unusable, or "": it is empty, or an H3 prompt lacks a section.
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
	}
	if w.Prompt = b.Finish(text); w.Prompt == "" {
		return "Your reply had no prompt."
	}
	return ""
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
