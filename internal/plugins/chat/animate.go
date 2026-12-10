package chat

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// customTheme lets the person's instruction decide what happens.
const customTheme = "custom"

const maxModifiers = 3

// AnimateInput turns gallery items into videos: an image becomes the opening frame and a video is
// extended from its last frame. Prompt skips the writer with a reviewed prompt for one item.
type AnimateInput struct {
	IDs             []int64                    `json:"ids"`
	Model           string                     `json:"model,omitempty"`
	GenerationModel string                     `json:"generationModel"`
	Theme           string                     `json:"theme,omitempty"`
	Instruction     string                     `json:"instruction,omitempty"`
	Modifiers       []string                   `json:"modifiers,omitempty"`
	Seconds         float64                    `json:"seconds,omitempty"`
	Prompt          string                     `json:"prompt,omitempty"`
	Settings        map[string]json.RawMessage `json:"settings,omitempty"`
}

type motionDraft struct {
	ID     int64  `json:"id"`
	Prompt string `json:"prompt,omitempty"`
	// Error says why Studio couldn't write or queue this item; the others still run.
	Error string `json:"error,omitempty"`
}

type animateResult struct {
	Prompts []motionDraft `json:"prompts"`
	Jobs    []store.Job   `json:"jobs"`
}

// motionWriters bounds how many motion prompts one request writes at once.
const motionWriters = 4

type animateBrief struct {
	theme string
	// family is the video model's family, which decides the prompt's format.
	family      string
	modifiers   []string
	video       queue.Capabilities
	guides      []string
	seconds     float64
	writerModel string
}

func (s *service) animateBrief(ctx context.Context, a store.Account, models []radiance.Model, input AnimateInput) (animateBrief, error) {
	video, err := s.generation(ctx, models, input.GenerationModel)
	if err != nil || video.Kind != "video" {
		return animateBrief{}, errGeneration
	}
	brief := animateBrief{video: video, seconds: input.Seconds, writerModel: input.Model}
	for _, m := range models {
		if m.ID == input.GenerationModel {
			brief.family = m.Family
		}
	}
	if input.Seconds < 0 || input.Seconds > 60 || len(input.Instruction) > 2000 || len(input.Modifiers) > maxModifiers {
		return brief, errInput
	}
	if input.Prompt != "" {
		return brief, nil
	}
	if brief.seconds == 0 {
		// The writer paces the clip to the length the model makes by default.
		prepared, err := s.Queue.Prepare(ctx, a, store.Job{Kind: "video", Model: input.GenerationModel, Request: json.RawMessage(`{"prompt":"x"}`)})
		if err != nil {
			return brief, err
		}
		var params struct{ Seconds json.Number }
		if json.Unmarshal(prepared.Request, &params) == nil {
			brief.seconds, _ = params.Seconds.Float64()
		}
	}
	theme := input.Theme
	if theme == "" && input.Instruction != "" {
		theme = customTheme
	}
	switch theme {
	case "":
		// With neither, the writer finds the scene in the image alone.
	case customTheme:
		if strings.TrimSpace(input.Instruction) == "" {
			return brief, fmt.Errorf("%w: describe what should happen", errInput)
		}
		brief.theme = "Custom: the person's instruction decides what happens. Make it happen with what is in the frame, and build the beats, camera and any sound around it without changing it. Bring in only what the instruction names, entering naturally (from out of frame, through a door) rather than appearing from nowhere.\nInstruction: " + input.Instruction
	default:
		style, err := s.style(ctx, a, "animate", theme)
		if err != nil {
			return brief, err
		}
		if style.Modifier {
			return brief, library.ErrStyle
		}
		brief.theme = style.Instruction
		if input.Instruction != "" {
			brief.theme += "\nThe person adds: " + input.Instruction
		}
	}
	for i, id := range input.Modifiers {
		if slices.Contains(input.Modifiers[:i], id) {
			continue
		}
		style, err := s.style(ctx, a, "animate", id)
		if err != nil {
			return brief, err
		}
		if !style.Modifier {
			return brief, library.ErrStyle
		}
		brief.modifiers = append(brief.modifiers, style.Instruction)
	}
	brief.guides, err = s.guides(ctx, a, input.GenerationModel, "animate")
	return brief, err
}

// h3Family is MiniMax H3's model family (H3 and FastH3), whose prompts take its own format.
const h3Family = "minimax_h3"

// h3FirstFrame is the line MiniMax's guide leads a first-frame (I2VA) prompt with.
const h3FirstFrame = "For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced."

// clipSeconds is the clip length the writer plans for, a typical one when the model's is unknown.
func (b animateBrief) clipSeconds() float64 { return cmp.Or(b.seconds, 5) }

// clipShots is how many shots a clip of seconds holds, each at least about 2.5 seconds.
func clipShots(seconds float64) int { return max(1, min(4, int(seconds/2.5))) }

// clipWords is how long a motion prompt for a clip of seconds runs, unless its guide says; H3's
// sectioned timeline runs longer than a paragraph.
func clipWords(seconds float64, h3 bool) int {
	if h3 {
		return min(280, int(90+20*seconds))
	}
	return min(200, int(50+15*seconds))
}

// clipSpeech is the most words a clip of seconds can speak and still leave room for action.
func clipSpeech(seconds float64) int { return max(4, int(2*seconds)) }

// instruction assembles the motion writer's system prompt for an item: a short scene with intent,
// shot like a film, in the video model's own format.
func (b animateBrief) instruction(model string, item store.Media) string {
	var parts []string
	add := func(text string) { parts = append(parts, text) }
	seconds := b.clipSeconds()
	length := strconv.FormatFloat(seconds, 'f', -1, 64)
	h3 := b.family == h3Family
	add("You direct a short video clip for the video model " + model + ". It receives the opening image as the clip's first frame and your prompt, nothing else. Write that prompt.")
	if item.Kind == "video" {
		add("This continues an existing clip: its last frame is the opening image, and the clip so far was made from the source prompt below. Don't replay it. Move the scene on with what happens next (a consequence, a reply, a reveal or an escalation), and pick up the camera where it ended.")
	}
	switch {
	case strings.TrimSpace(item.Caption) != "":
		add("You can't see the image, but its caption, tags and source prompt below say what it shows. First pick out who and what is in it, the setting, the props within reach, the light, the shot size and angle, and the style (photograph, 3D, anime, painting). Everything that happens grows out of those.")
	case strings.TrimSpace(item.Prompt) != "":
		add("You can't see the image, but its source prompt below says what it shows. First pick out who and what is in it, the setting, the props within reach, the light, the framing and the style. Everything that happens grows out of those.")
	default:
		add("You can't see the image: use only what its title and notes below establish.")
	}
	add("Name each person, animal or object by how it looks (\"the woman in the red wool coat\", \"the tabby cat\"), never \"the subject\". Keep everyone's identity, face, build and outfit, the place, the style and the light consistent in every shot unless the theme or request changes them.")
	add("Make it a small scene with intent, not a moving photograph: the setup the opening image already shows, an action or turn, and a beat it ends on (a reaction, a reveal, a punchline or a consequence). Find the action in what is particular to this image: something done with the setting, a prop or another person or animal in frame, a reaction to a sound or movement, or a small surprise the place makes plausible. A new person enters only when the theme or request asks for one, from out of frame or through a door. Leave out idle motion (breathing, swaying, blinking, hair in the wind), smiling or looking into the lens and stock gestures, unless asked.")
	shots := clipShots(seconds)
	if shots == 1 {
		add(fmt.Sprintf("The clip lasts %s seconds: one shot carried by a strong, motivated camera move, with a single beat that lands by about %.1f seconds.", length, math.Round(seconds*7)/10))
	} else {
		add(fmt.Sprintf("The clip lasts %s seconds: plan it as up to %d shots, using at least two unless the theme or request asks for one continuous take. The first shot opens on the image exactly as it is and holds it at least 2 seconds; every later shot lasts at least 2 seconds and adds something new, such as a close-up of a hand or a detail, a reaction, a reverse angle on whoever is spoken to, a wide reveal of the place or a point of view. Cut on an action or a line. Let the last beat land by about %.1f seconds.", length, shots, math.Round(seconds*8)/10))
	}
	add("Everything moves at real-time speed and each action finishes within its shot: leave out what takes longer (crossing a large room, changing clothes, a long chain of tasks).")
	add("Direct the camera like a film. Give every shot a size and angle (extreme wide, wide, medium, close-up, extreme close-up, insert; eye level, low angle, high angle, overhead, over-the-shoulder, point of view) and one camera behavior with its speed: static, push in or dolly in, pull out, truck, pan, tilt, tracking shot, arc (orbit), crane, handheld, whip pan, zoom or rack focus. Motivate each move (track a runner, push in on a reaction, whip pan to a sound, rack focus from the foreground to a face, pull out to reveal the place) and vary them between shots. The light changes only when something in the scene changes it: a lamp switched on, a door opening, lightning, a passing cloud, headlights.")
	add("Keep physics, anatomy and scale believable unless the image's style is stylized and the theme or request wants it: no transformations, objects appearing from nowhere or impossible stunts. Keep hand actions simple and readable, and add no on-screen text the image lacks.")
	if b.video.Audio {
		add(fmt.Sprintf("This model makes sound and lip-synced speech with the picture. When a person (or a talking character in a stylized image) is in the frame and the moment suits it, give them dialogue: one or two short, natural lines of 3 to 12 words that fit who they are and this moment, said to someone in or just out of frame rather than to the camera. Attribute each line to a visible speaker named by their look, with their voice (age, pitch, accent or delivery), in the shot where they speak, with their lips moving. Use at most two speakers and about %d spoken words in all. With no person in frame, use no dialogue. Then give the place's ambience and the sound each action makes as it happens (footsteps, a door, a cup set down), and music only when the scene has a source for it or the theme calls for a score.", clipSpeech(seconds)))
	} else {
		add("This model makes no sound: describe only what is seen, with no quoted dialogue, sound or music, and show anyone talking by their lips and gestures.")
	}
	if h3 {
		add(fmt.Sprintf(`Write in MiniMax H3's own format: the sections below in this order, each label followed by a colon and its text on the same line, with a blank line between them. Studio adds H3's first-frame line itself, so don't write it.
integrated_multimodal_description: the timeline, in the present tense. Begin with "[Shot 1]", the style and the opening composition as <Picture 1> shows it ("[Shot 1] Live-action, cinematic, a medium shot of the woman in the red coat shown in <Picture 1> ..."), then the action. Begin each later shot with its number and its cut time in MM:SS.mmm, strictly increasing and inside the %s seconds: "[Shot 2] At %s, the camera cuts to a close-up of ...". Write each camera move as an action, with "with small amplitude" or "with large amplitude" and "at slow speed" or "at fast speed" where they matter: "the camera pushes in with small amplitude at slow speed toward her hands". Mark each speaker with a stable ID right after the phrase that first introduces them and their voice, then exactly one "says:" and the words in <d> tags after a language tag: the old fisherman with a gravelly, slow voice (S1) says: <d>[English] Tide's turning.</d> Inside <d> put only the language tag and the words, ending with one period, question mark or exclamation mark; keep the delivery outside.
overall_soundscape: one to four sentences of ambience, the sounds of the actions and non-verbal human sounds, without dialogue.
non_diegetic_music: one to three sentences of the score's instruments, tempo and dynamics, without mood words, or N/A when there is none.`, length, h3CutTime(seconds)))
	} else {
		cuts := ""
		if shots > 1 {
			cuts = " Name each cut in the prose with the new shot's size and angle (\"The view cuts to a close-up of her hands ...\", \"A hard cut to a low angle on ...\")."
		}
		speech := ""
		if b.video.Audio {
			speech = " Put each spoken line in double quotes right after its speaker and voice (The barista, in a warm, quick voice, says, \"Last one of the day.\") and weave each sound in where it happens."
		}
		add("Write one paragraph in the present tense, in time order, opening on the image as it is." + cuts + speech)
	}
	add(fmt.Sprintf("Leave out filler (stunning, breathtaking, beautiful, masterpiece, smooth, dynamic, epic). Describe only what is seen and heard. Write about %d words unless the guide sets a length.", clipWords(seconds, h3)))
	add(plugin.AmericanEnglish)
	add("Reply with only the prompt in plain text, without preamble, Markdown or enclosing quotes.")
	if b.theme != "" {
		add("Theme: " + b.theme)
	}
	if len(b.modifiers) > 0 {
		add("Fold these modifiers into the same scene rather than adding separate events, in proportion, and apply any that repeats the theme only once:\n- " + strings.Join(b.modifiers, "\n- "))
	}
	for _, guide := range b.guides {
		add("Prompting guide: " + guide)
	}
	return strings.Join(parts, "\n")
}

// h3CutTime is an example cut time for a clip of seconds, in H3's MM:SS.mmm, about two fifths in.
func h3CutTime(seconds float64) string {
	at := max(2, math.Round(seconds*0.8)/2)
	return fmt.Sprintf("00:%06.3f", at)
}

// motionSource is what the motion writer knows of an item's frame, as data.
func motionSource(item store.Media) string {
	source, _ := json.Marshal(map[string]any{"caption": item.Caption, "sourcePrompt": item.Prompt, "tags": item.Tags,
		"title": item.Title, "notes": item.Notes})
	return "Source, as data: " + string(source)
}

func (s *service) writeMotion(ctx context.Context, b animateBrief, model string, item store.Media) (string, error) {
	reply, err := s.Radiance.Chat(ctx, b.writerModel, []radiance.ChatMessage{
		{Role: "system", Content: b.instruction(model, item)},
		{Role: "user", Content: motionSource(item)},
	}, nil, nil)
	text := strings.TrimSpace(reply.Content)
	if strings.Count(text, `"`) == 2 && strings.HasPrefix(text, `"`) && strings.HasSuffix(text, `"`) {
		// Only enclosing quotes go: a prompt may end on a quoted line.
		text = strings.TrimSpace(text[1 : len(text)-1])
	}
	if err == nil && text == "" {
		err = errReply
	}
	return b.finish(text), err
}

// finish readies a written motion prompt for the video model: H3 reads the opening image as
// <Picture 1> only when its first-frame line leads the prompt.
func (b animateBrief) finish(text string) string {
	if b.family != h3Family || text == "" {
		return text
	}
	return h3FirstFrame + "\n\n" + strings.TrimSpace(strings.TrimPrefix(text, h3FirstFrame))
}

// Animate writes a motion prompt for each item, unless one was reviewed, and queues the videos
// in one batch. With run false it only writes the prompts for review.
func (s *service) Animate(ctx context.Context, a store.Account, input AnimateInput, run bool) (animateResult, error) {
	result := animateResult{Prompts: []motionDraft{}, Jobs: []store.Job{}}
	if !store.ValidSelection(input.IDs) || len(input.IDs) > queue.MaxReuse || len(input.Prompt) > 16384 ||
		input.Prompt != "" && len(input.IDs) != 1 {
		return result, errInput
	}
	if input.Prompt == "" && !a.Access.Features["promptAssistant"] {
		return result, store.FeatureError("promptAssistant")
	}
	items := make([]store.Media, 0, len(input.IDs))
	for _, id := range input.IDs {
		item, err := s.Store.Media(ctx, a.ID, id)
		if err != nil {
			return result, err
		}
		if item.DeletedAt != nil || item.Kind != "image" && item.Kind != "video" {
			return result, errInput
		}
		items = append(items, item)
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return result, err
	}
	brief, err := s.animateBrief(ctx, a, models, input)
	if err != nil {
		return result, err
	}
	if input.Prompt == "" {
		if _, err := chatModel(models, input.Model); err != nil {
			return result, err
		}
	}
	result.Prompts = make([]motionDraft, len(items))
	slots := make(chan struct{}, motionWriters)
	var wg sync.WaitGroup
	for i, item := range items {
		result.Prompts[i] = motionDraft{ID: item.ID, Prompt: input.Prompt}
		if input.Prompt != "" {
			continue
		}
		wg.Go(func() {
			slots <- struct{}{}
			defer func() { <-slots }()
			prompt, err := s.writeMotion(ctx, brief, input.GenerationModel, item)
			if err != nil {
				result.Prompts[i].Error = "Studio couldn't write this motion prompt"
				return
			}
			result.Prompts[i].Prompt = prompt
		})
	}
	wg.Wait()
	if !run {
		return result, nil
	}
	for i, item := range items {
		if result.Prompts[i].Error != "" {
			continue
		}
		params := map[string]json.RawMessage{}
		maps.Copy(params, input.Settings)
		params["enhance"] = asWritten
		params["prompt"], _ = json.Marshal(result.Prompts[i].Prompt)
		if input.Seconds > 0 {
			params["seconds"], _ = json.Marshal(strconv.FormatFloat(input.Seconds, 'f', -1, 64))
		}
		source := item.ID
		if item.Kind == "video" {
			// The clip is extended from its real last frame, kept in the gallery as its reference.
			frame, err := s.Media.SaveFrame(ctx, item, -0.1)
			if err != nil {
				result.Prompts[i].Error = "Studio couldn't read the clip's last frame"
				continue
			}
			source = frame.ID
		}
		params["referenceIds"], _ = json.Marshal([]int64{source})
		request, err := json.Marshal(params)
		if err != nil {
			return result, err
		}
		action := "animate"
		if item.Kind == "video" {
			action = "extend"
		}
		result.Jobs = append(result.Jobs, store.Job{Kind: "video", Model: input.GenerationModel,
			Request: request, ParentID: &item.ID, Action: action})
	}
	if len(result.Jobs) == 0 {
		return result, nil
	}
	if err := s.Queue.AdmitBatch(ctx, a, result.Jobs, nil); err != nil {
		return result, err
	}
	return result, nil
}

func (s *service) animate(run bool) func(http.ResponseWriter, *http.Request, store.Account) {
	return func(w http.ResponseWriter, r *http.Request, a store.Account) {
		var input AnimateInput
		if !plugin.Decode(w, r, &input) {
			return
		}
		result, err := s.Animate(r.Context(), a, input, run)
		if respond(w, err) {
			status := http.StatusOK
			if run {
				status = http.StatusAccepted
			}
			plugin.JSON(w, status, result)
		}
	}
}
