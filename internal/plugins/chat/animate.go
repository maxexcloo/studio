package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/library"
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
	theme       string
	modifiers   []string
	video       queue.Capabilities
	guides      []string
	seconds     float64
	writerModel string
}

func (s *service) animateBrief(ctx context.Context, a store.Account, models []radiance.Model, input AnimateInput) (animateBrief, error) {
	video, err := generation(models, input.GenerationModel)
	if err != nil || video.Kind != "video" {
		return animateBrief{}, errGeneration
	}
	brief := animateBrief{video: video, seconds: input.Seconds, writerModel: input.Model}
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
	if theme == "" {
		theme = customTheme
	}
	if theme == customTheme {
		if strings.TrimSpace(input.Instruction) == "" {
			return brief, fmt.Errorf("%w: describe what should happen", errInput)
		}
		brief.theme = "Custom: the person's instruction decides what happens. Make it happen with what is in the frame, and build the beats, camera and any sound around it without changing it. Bring in only what the instruction names, entering naturally (from out of frame, through a door) rather than appearing from nowhere.\nInstruction: " + input.Instruction
	} else {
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

// instruction assembles the motion writer's system prompt for an item, following legacy's
// Animate & Extend and its Dream Motion rules for one continuous shot.
func (b animateBrief) instruction(model string, item store.Media) string {
	var parts []string
	add := func(text string) { parts = append(parts, text) }
	add("Write a motion prompt for " + model + " in the guide's image-to-video format. The video model receives the opening image. If the guide requires full sections, begin each with its exact label and a colon, in order with blank lines between them. Otherwise write one paragraph.")
	if item.Kind == "video" {
		add("This continues an existing clip: its last frame is the image the new clip starts from, and the clip so far was made from the source prompt below. Don't replay its action: escalate it or turn it, with a new development, a reaction, a reveal or a consequence of what just happened, and carry on the camera's motion from where it ended.")
	}
	switch {
	case strings.TrimSpace(item.Caption) != "":
		add("You can't see that frame, but its caption below says what it shows and the source prompt what it was made from. Before writing, pick out its main subject, the setting and the composition (shot size, angle, where the subject sits in frame) from them, and ground every movement in that.")
	case strings.TrimSpace(item.Prompt) != "":
		add("You can't see that frame, but the source prompt below says what it shows. Before writing, pick out its main subject, the setting and the composition from it, and ground every movement in that.")
	default:
		add("You can't see that frame: move only what the title and notes below establish.")
	}
	add("Name the main subject by what it visibly is (such as \"the woman in the red wool coat\" or \"the tabby cat\"), never \"the subject\", and keep the motion in its setting and framing. The frame defines the opening pose, arrangement and visible details. Keep identity, face, body, outfit, setting, style, light and mood unless the theme or request changes them; never invent a light source or event to force a change. Keep the source prompt's intent.")
	add("Write one continuous shot in the present tense, at real-time speed unless asked otherwise: no cuts, transitions, scene changes or new locations, and no one appearing from nowhere or transforming. Only the main subject acts unless the theme or request asks for more; anyone else in frame only reacts.")
	seconds := "a few"
	if b.seconds > 0 {
		beats := 2
		if b.seconds > 6 {
			beats = 3
		}
		seconds = strconv.FormatFloat(b.seconds, 'f', -1, 64)
		add(fmt.Sprintf("The clip is only %s seconds long: write for exactly that time. Use %d connected beats of about %.1f seconds each, in order: movement already under way, its visible development, then the result or reaction the last frame lands on. Start moving in the first second and let the most interesting change land by about %.1f seconds so it is seen. Leave out anything that needs more than %s seconds (crossing a room, changing clothes, several separate actions in a row).",
			seconds, beats, b.seconds/float64(beats), math.Round(b.seconds*6)/10, seconds))
	} else {
		add("Use two or three connected beats, in order: movement already under way, a visible change, then the result or reaction the last frame lands on. Let the change land by the middle so it is seen, and leave out anything that needs more than a few seconds.")
	}
	add("Write one through-line of action that this frame sets up, each beat following from the last, built on what is particular to it (its subject, props, weather, light) rather than a stock gesture. Unless the theme or request asks for one, leave out laughing, grinning or smiling at the camera, looking or turning to the lens, touching or flipping hair and sighs, and end on the action's own result. Use concrete physical details: what the hands, eyes and body do, their speed, balance and contact, and what responds.")
	add("Name one camera behavior in standard terms (static shot, push in, pull back, pan, tilt, track, arc, crane or handheld), with its speed and the framing it ends on, using any the theme or request asks for. Choose one that keeps the action readable and finishes within " + seconds + " seconds: a slow move or a static shot for a short clip or a small action, a tracking or arcing move to follow a larger one.")
	seen := "."
	if b.video.Audio {
		speech := 10
		if b.seconds > 0 {
			speech = int(2.5 * b.seconds)
		}
		add(fmt.Sprintf("This model makes sound with the picture. Name the ambience of the place and the sounds the visible action makes, as they happen. Include speech only when the scene and theme support it, assigned to one established speaker with visible lip movement, written once in double quotes with one speech verb. Keep all speech to at most about %d words. Add music only when the scene has a source for it or the theme calls for it.", speech))
		seen = " and hears."
	} else {
		add("This model makes no sound: describe only what is seen, with no quoted dialogue, sound or music; show anyone talking by their lips and gestures.")
	}
	add(fmt.Sprintf("Omit filler (stunning, breathtaking, beautiful, masterpiece, smooth, dynamic). Describe only what the viewer sees%s Write about %d words unless the guide sets a length.", seen, motionWords(b.seconds)))
	add(plugin.AmericanEnglish)
	add("Reply with only the prompt in plain text, without preamble, Markdown or enclosing quotes.")
	add("Theme: " + b.theme)
	if len(b.modifiers) > 0 {
		add("Fold these modifiers into the same through-line rather than adding separate events, in proportion, and apply any that repeats the theme only once:\n- " + strings.Join(b.modifiers, "\n- "))
	}
	for _, guide := range b.guides {
		add("Prompting guide: " + guide)
	}
	return strings.Join(parts, "\n")
}

// motionWords is how long a motion prompt for a clip of seconds runs, unless its guide says.
func motionWords(seconds float64) int {
	if seconds <= 0 {
		return 100
	}
	return min(160, max(60, int(40+12*seconds)))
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
	text := strings.Trim(strings.TrimSpace(reply.Content), `"`)
	if err == nil && text == "" {
		err = errReply
	}
	return text, err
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
		return result, store.ErrForbidden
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
		for key, value := range input.Settings {
			params[key] = value
		}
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
		result.Jobs = append(result.Jobs, store.Job{Kind: "video", Model: input.GenerationModel,
			Request: request, ParentID: &item.ID})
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
