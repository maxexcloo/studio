package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste"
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
	IDs             []int64  `json:"ids"`
	Model           string   `json:"model,omitempty"`
	GenerationModel string   `json:"generationModel"`
	Theme           string   `json:"theme,omitempty"`
	Instruction     string   `json:"instruction,omitempty"`
	Modifiers       []string `json:"modifiers,omitempty"`
	Seconds         float64  `json:"seconds,omitempty"`
	Prompt          string   `json:"prompt,omitempty"`
	// Context adds extra user or session context (Dream card notes/brief, Iterate trail history, or
	// user direction) alongside any theme or instruction.
	Context string `json:"context,omitempty"`
	// Trail is the Iterate trail the clips join, kept as their origin reference.
	Trail string `json:"trail,omitempty"`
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

// animateBrief is the motion writer's brief for a request's items, and the chat model that writes.
type animateBrief struct {
	motion.Brief
	writerModel string
}

func (s *service) animateBrief(ctx context.Context, a store.Account, models []radiance.Model, input AnimateInput) (animateBrief, error) {
	video, err := s.generation(ctx, models, input.GenerationModel)
	if err != nil || video.Kind != "video" {
		return animateBrief{}, errGeneration
	}
	brief := animateBrief{Brief: motion.Brief{Model: input.GenerationModel, Audio: video.Audio, Seconds: input.Seconds}, writerModel: input.Model}
	for _, m := range models {
		if m.ID == input.GenerationModel {
			brief.Family = m.Metadata.FamilyName
		}
	}
	if input.Seconds < 0 || input.Seconds > 60 || len(input.Instruction) > 2000 || len(input.Context) > 2000 || len(input.Modifiers) > maxModifiers {
		return brief, errInput
	}
	brief.Context = strings.TrimSpace(input.Context)
	if input.Prompt != "" {
		return brief, nil
	}
	if brief.Seconds == 0 {
		// The writer paces the clip to the length the model makes by default.
		prepared, err := s.Queue.Prepare(ctx, a, store.Job{Kind: "video", Model: input.GenerationModel, Request: json.RawMessage(`{"prompt":"x"}`)})
		if err != nil {
			return brief, err
		}
		var params struct{ Seconds json.Number }
		if json.Unmarshal(prepared.Request, &params) == nil {
			brief.Seconds, _ = params.Seconds.Float64()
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
		brief.Theme = "Custom: the person's instruction decides what happens. Make it happen with what is in the frame, and build the beats, camera and any sound around it without changing it. Bring in only what the instruction names, entering naturally (from out of frame, through a door) rather than appearing from nowhere.\nInstruction: " + input.Instruction
	default:
		style, err := s.style(ctx, a, "animate", theme)
		if err != nil {
			return brief, err
		}
		if style.Modifier {
			return brief, library.ErrTemplate
		}
		brief.Theme = style.Instruction
		if input.Instruction != "" {
			brief.Theme += "\nThe person adds: " + input.Instruction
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
			return brief, library.ErrTemplate
		}
		brief.Modifiers = append(brief.Modifiers, style.Instruction)
	}
	if s.Enabled("taste") {
		steering, err := taste.SteeringFor(ctx, s.Store, a.ID, "writing")
		if err != nil {
			return brief, err
		}
		brief.Never = steering.Phrases()
	}
	brief.Guides, err = s.guides(ctx, a, models, input.GenerationModel)
	return brief, err
}

func (s *service) writeMotion(ctx context.Context, a store.Account, b animateBrief, item store.Media) (string, error) {
	b.Opening = &item
	var images []string
	if item.Kind == "image" && s.Media != nil {
		if m, err := s.model(ctx, a, b.writerModel); err == nil && m.Capabilities.ImageInput {
			if image, err := s.Media.ThumbnailURL(item, 1<<20); err == nil && image != "" {
				b.Seeing = true
				images = []string{image}
			}
		}
	}
	messages := b.Messages()
	if len(images) > 0 {
		messages[1].Images = images
	}
	written, err := writeAs(radiance.WithTemperature(ctx, 0.7), s, a, b.writerModel, messages, b.Check)
	return written.Prompt, err
}

// Animate writes a motion prompt for each item, unless one was reviewed, and queues the videos
// in one batch. With run false it only writes the prompts for review.
func (s *service) Animate(ctx context.Context, a store.Account, input AnimateInput, run bool) (animateResult, error) {
	result := animateResult{Prompts: []motionDraft{}, Jobs: []store.Job{}}
	if !store.ValidSelection(input.IDs) || len(input.IDs) > queue.MaxReuse || len(input.Prompt) > 16384 || len(input.Trail) > 64 ||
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
		if item.Kind != "image" && item.Kind != "video" {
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
		if _, err := s.model(ctx, a, input.Model); err != nil {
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
			prompt, err := s.writeMotion(ctx, a, brief, item)
			if err != nil {
				slog.Warn("Studio could not write a motion prompt", "media", item.ID, "model", brief.writerModel, "error", err)
				result.Prompts[i].Error = "Studio couldn't write this motion prompt: " + err.Error()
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
		in := store.JobInput{Prompt: result.Prompts[i].Prompt, Enhance: enhanceOff}
		if input.Seconds > 0 {
			in.Seconds = &input.Seconds
		}
		in.References = []store.Reference{{ID: item.ID}}
		job := in.Job("video", queue.ReusedProvider("video", input.GenerationModel))
		job.Model, job.ParentID, job.Action, job.OriginRef = input.GenerationModel, &item.ID, "animate", input.Trail
		if err := s.Media.Extend(ctx, a.ID, &job); err != nil {
			result.Prompts[i].Error = "Studio couldn't read the clip's last frame"
			continue
		}
		result.Jobs = append(result.Jobs, job)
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
