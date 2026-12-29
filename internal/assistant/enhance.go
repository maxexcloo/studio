package assistant

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// A job's Enhance names the Improve Prompt style its prompt is rewritten with just before it
// runs; "off" sends the prompt as written.
const enhanceOff = "off"

// tidyStyle is the lightest level, which adds nothing.
const tidyStyle = "improve:tidy"

// Negative prompts follow the level, rewritten in the same reply as the prompt: Tidy only cleans
// them up, any other style also extends them.
const (
	tidyNegative    = "Also tidy the negative prompt below (comma-separated unwanted traits): fix spelling, write in English, deduplicate, and add nothing."
	extendNegative  = "Also extend the negative prompt below: keep existing entries and add up to eight relevant traits to avoid, comma-separated in English (at most 50 words total), never naming anything the prompt asks for."
	writtenNegative = "Also write a negative prompt: " + prompts.NegativeTraits + ", never naming anything the prompt asks for."
)

var negativeReply = prompts.JSON(`{"text": "<the rewritten prompt>", "negative": "<the negative prompt>"}`)

// enhanceMemo keeps each rewrite for the jobs admitted together, so a run's jobs, a comparison's
// sides and a retry all send the same prompt.
type enhanceMemo struct {
	mu      sync.Mutex
	written map[enhanceKey]enhancement
}

type enhanceKey struct {
	account, group                         int64
	model, style, addOns, prompt, negative string
}

type enhancement struct{ prompt, negative, model, guide string }

// PrepareEnhance settles a job's enhancement when it's admitted: the level and add-ons the job
// names, else, for a prompt a person typed in Studio, the account's, which drop a style that's gone
// or every add-on when the prompt assistant isn't allowed. Prompts from Chat, MCP or Dream are
// already written.
func (s *Service) PrepareEnhance(ctx context.Context, a store.Account, job *store.Job, params map[string]json.RawMessage) error {
	var prompt string
	_ = json.Unmarshal(params["prompt"], &prompt)
	style, chosen := job.Enhance, job.Enhance != ""
	addOns, chosenAddOns := job.EnhanceAddOns, job.EnhanceAddOns != nil
	job.Enhance, job.EnhanceAddOns = "", nil
	typed := job.Origin == "" || job.Origin == store.OriginComposer
	allowed := a.Access.Features["promptAssistant"]
	// Audio's text is spoken or sung as written.
	if strings.TrimSpace(prompt) == "" || job.Kind == "audio" {
		return nil
	}
	var preferences store.Preferences
	follows := typed && allowed
	if (!chosen || !chosenAddOns) && follows {
		var err error
		if preferences, err = s.Store.Preferences(ctx, a.ID); err != nil {
			return err
		}
		if !chosen {
			style = cmp.Or(preferences.Enhance, store.DefaultEnhance)
		}
		// Nobody asked for the default level, so a Studio with no text model runs without it.
		if !chosen && preferences.Enhance == "" {
			_, err := s.Writer(ctx, a, "")
			if _, none := errors.AsType[plugin.ToolError](err); none {
				style = enhanceOff
			}
		}
	}
	if style == enhanceOff {
		style = ""
	}
	if (style != "" || slices.ContainsFunc(addOns, writes)) && !allowed {
		if chosen && style != "" || chosenAddOns {
			return store.FeatureError("promptAssistant")
		}
		return nil
	}
	if style != "" {
		if _, err := s.style(ctx, a, "improve", style); err != nil {
			if chosen || !errors.Is(err, library.ErrTemplate) {
				return queue.FieldError{Field: "request.enhance", Err: err}
			}
			style = ""
		}
	}
	if !chosenAddOns && follows {
		addOns = preferences.AddOns(style)
	}
	kept := []string{}
	for _, id := range addOns {
		if id != store.AddOnGuides && id != store.AddOnNegative {
			if _, err := s.style(ctx, a, "improve", id); err != nil {
				if chosenAddOns || !errors.Is(err, library.ErrTemplate) {
					return queue.FieldError{Field: "request.enhanceAddOns", Err: err}
				}
				continue
			}
		}
		if !slices.Contains(kept, id) {
			kept = append(kept, id)
		}
	}
	job.Enhance = style
	if addOns != nil {
		job.EnhanceAddOns = kept
	}
	return nil
}

// writes reports whether an add-on has the writer write something; Follow Guides only steers it.
func writes(addOn string) bool { return addOn != store.AddOnGuides }

// Enhance rewrites the prompt, and any negative prompt, of a job that names an Improve Prompt
// level or an add-on that writes, just before it runs. A failed rewrite fails the job, saying why,
// rather than running the prompt as typed.
func (s *Service) Enhance(ctx context.Context, a store.Account, job *store.Job, params map[string]json.RawMessage) error {
	var prompt, negative string
	style := job.Enhance
	if style == "" && !slices.ContainsFunc(job.EnhanceAddOns, writes) || json.Unmarshal(params["prompt"], &prompt) != nil {
		return nil
	}
	_ = json.Unmarshal(params["negative_prompt"], &negative)
	key := enhanceKey{a.ID, cmp.Or(job.GroupID, job.ID), job.Model, style, strings.Join(job.EnhanceAddOns, ","), prompt, negative}
	s.enhanced.mu.Lock()
	written, ok := s.enhanced.written[key]
	s.enhanced.mu.Unlock()
	if !ok {
		var err error
		if written, err = s.rewrite(ctx, a, job, params, prompt, negative); err != nil {
			if ctx.Err() != nil {
				return err
			}
			slog.Warn("Enhance failed", "job", job.ID, "style", style, "trace", radiance.Trace(ctx), "error", err)
			return unenhanced(err)
		}
		s.enhanced.mu.Lock()
		if s.enhanced.written == nil || len(s.enhanced.written) > 500 {
			s.enhanced.written = map[enhanceKey]enhancement{}
		}
		s.enhanced.written[key] = written
		s.enhanced.mu.Unlock()
	}
	params["prompt"], _ = json.Marshal(written.prompt)
	queue.Note(job, params, store.StepEnhanced, written.model, written.guide)
	if written.negative != "" {
		params["negative_prompt"], _ = json.Marshal(written.negative)
		queue.Note(job, params, store.StepNegative, written.model, "")
	}
	return nil
}

// unenhanced is a failed rewrite as its job reports it. A refusal is final, as its uncensored
// version has refused too where one may be asked; anything else runs again.
func unenhanced(err error) error {
	const instead = "or turn Enhance off to run it as written"
	failed := func(why string) error { return queue.Unwritten{Text: why + ", " + instead, Err: err} }
	_, none := errors.AsType[plugin.ToolError](err)
	switch {
	case errors.Is(err, radiance.ErrRefused):
		return queue.Permanent{Err: failed("The text model declined to enhance this prompt — edit it")}
	case none, errors.Is(err, ErrModel), errors.Is(err, ErrUnavailable), errors.Is(err, radiance.ErrNoModel):
		return failed("Enhance has no text model to write with — try again later")
	case radiance.Busy(err):
		return failed("The text model Enhance uses is busy or not answering — try again later")
	case errors.Is(err, ErrReply):
		return failed("The text model's rewrite of this prompt wasn't usable — try again")
	}
	return failed("Enhance couldn't rewrite this prompt — try again")
}

func (s *Service) rewrite(ctx context.Context, a store.Account, job *store.Job, params map[string]json.RawMessage, prompt, negative string) (enhancement, error) {
	writer, err := s.Writer(ctx, a, "")
	if err != nil {
		return enhancement{}, err
	}
	input := AssistantInput{Action: "rewrite", Model: writer, Prompt: prompt, Negative: strings.TrimSpace(negative), TemplateID: job.Enhance, GenerationModel: job.Model}
	if job.EnhanceAddOns != nil {
		input.AddOns = &job.EnhanceAddOns
	}
	for _, lora := range store.LoRAsOf(params) {
		input.LoRAs = append(input.LoRAs, lora.Name)
	}
	for _, ref := range job.References {
		input.ReferenceIDs = append(input.ReferenceIDs, ref.ID)
	}
	ctx, writers := radiance.WithWriters(ctx)
	draft, err := s.Assist(ctx, a, input)
	if err != nil {
		return enhancement{}, err
	}
	out := enhancement{prompt: strings.TrimSpace(draft.Text), negative: draft.Negative, model: writers.Last(), guide: draft.Guide}
	if out.prompt == "" {
		return enhancement{}, ErrReply
	}
	return out, nil
}

// negativeOnly is a rewrite with no level or style: the prompt as typed, with a negative prompt
// written for a model that applies one when Negative Prompt asks for it.
func (s *Service) negativeOnly(ctx context.Context, a store.Account, input AssistantInput, write bool) (AssistantDraft, error) {
	out := AssistantDraft{Text: input.Prompt}
	if !write || input.GenerationModel == "" {
		return out, nil
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return AssistantDraft{}, err
	}
	c, err := s.Generation(ctx, models, input.GenerationModel)
	if err != nil || !c.Negative {
		return out, err
	}
	written, err := s.Assist(ctx, a, AssistantInput{Action: "negative", Model: input.Model, Prompt: input.Prompt, GenerationModel: input.GenerationModel,
		Context: input.Context, LoRAs: input.LoRAs, ReferenceIDs: input.ReferenceIDs})
	out.Negative = written.Text
	return out, err
}

// maxChange is how much of the change asked for a step keeps, in bytes.
const maxChange = 300
