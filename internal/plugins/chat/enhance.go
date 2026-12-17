package chat

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

// A job's Enhance names the Improve Prompt style its prompt is rewritten with just before it
// runs; "off" sends the prompt as written.
const enhanceOff = "off"

// tidyStyle is the lightest level, which adds nothing.
const tidyStyle = "improve:tidy"

// Negative prompts follow the level: Tidy only cleans them up, any other style also extends them.
const (
	tidyNegative   = "Tidy the supplied negative prompt of a visual generation: a comma-separated list of unwanted traits. Fix spelling, write it in English, merge repeated entries and drop anything that isn't a trait to avoid. Add nothing. Reply with JSON only: {\"text\": \"<the negative prompt>\"}."
	extendNegative = "Extend the negative prompt of the supplied visual generation, given as JSON: keep every entry and add up to eight unwanted traits (artifacts, defects, styles) likely to spoil this image, in English, comma-separated, at most 50 words in all. Never list anything the prompt asks for. Reply with JSON only: {\"text\": \"<the negative prompt>\"}."
)

// enhanceMemo keeps each rewrite for the jobs admitted together, so a run's jobs, a comparison's
// sides and a retry all send the same prompt.
type enhanceMemo struct {
	mu      sync.Mutex
	written map[enhanceKey]enhancement
}

type enhanceKey struct {
	account, group                 int64
	model, style, prompt, negative string
}

type enhancement struct{ prompt, negative string }

// prepareEnhance settles a job's enhancement when it's admitted: the style the job names, else,
// for a prompt a person typed in Studio, the account's default, which is dropped when the style is
// gone or the prompt assistant isn't allowed. Prompts from Chat, MCP or Dream are already written.
func (s *service) prepareEnhance(ctx context.Context, a store.Account, job *store.Job, params map[string]json.RawMessage) error {
	var prompt string
	_ = json.Unmarshal(params["prompt"], &prompt)
	style, chosen := job.Enhance, job.Enhance != ""
	job.Enhance = ""
	typed := job.Origin == "" || job.Origin == store.OriginComposer
	if !chosen && typed && a.Access.Features["promptAssistant"] {
		preferences, err := s.Store.Preferences(ctx, a.ID)
		if err != nil {
			return err
		}
		style = preferences.Enhance
	}
	// Audio's text is spoken or sung as written.
	if style == "" || style == enhanceOff || strings.TrimSpace(prompt) == "" || job.Kind == "audio" {
		return nil
	}
	if chosen && !a.Access.Features["promptAssistant"] {
		return store.FeatureError("promptAssistant")
	}
	if _, err := s.style(ctx, a, "improve", style); err != nil {
		if !chosen && errors.Is(err, library.ErrTemplate) {
			return nil
		}
		return queue.FieldError{Field: "request.enhance", Err: err}
	}
	job.Enhance = style
	return nil
}

// enhance rewrites the prompt, and any negative prompt, of a job that names an Improve Prompt
// style, with the model's prompting guide, just before it runs. A failed rewrite leaves the prompt
// as written rather than failing the job.
func (s *service) enhance(ctx context.Context, a store.Account, job *store.Job, params map[string]json.RawMessage) error {
	var prompt, negative string
	style := job.Enhance
	if style == "" || json.Unmarshal(params["prompt"], &prompt) != nil {
		return nil
	}
	_ = json.Unmarshal(params["negative_prompt"], &negative)
	key := enhanceKey{a.ID, cmp.Or(job.GroupID, job.ID), job.Model, style, prompt, negative}
	s.enhanced.mu.Lock()
	written, ok := s.enhanced.written[key]
	s.enhanced.mu.Unlock()
	if !ok {
		var err error
		if written, err = s.rewrite(ctx, a, job, params, style, prompt, negative); err != nil {
			if ctx.Err() != nil {
				return err
			}
			slog.Warn("Enhance failed; the job runs with its prompt as written", "job", job.ID, "style", style, "error", err)
			return nil
		}
		s.enhanced.mu.Lock()
		if s.enhanced.written == nil || len(s.enhanced.written) > 500 {
			s.enhanced.written = map[enhanceKey]enhancement{}
		}
		s.enhanced.written[key] = written
		s.enhanced.mu.Unlock()
	}
	params["prompt"], _ = json.Marshal(written.prompt)
	if written.negative != "" {
		params["negative_prompt"], _ = json.Marshal(written.negative)
	}
	return nil
}

func (s *service) rewrite(ctx context.Context, a store.Account, job *store.Job, params map[string]json.RawMessage, style, prompt, negative string) (enhancement, error) {
	writer, err := s.writer(ctx, a, "")
	if err != nil {
		return enhancement{}, err
	}
	input := assistantInput{Action: "rewrite", Model: writer, Prompt: prompt, TemplateID: style}
	// Cloud models have no prompting guide to follow.
	if job.Provider != store.ProviderCloud {
		input.GenerationModel = job.Model
	}
	var loras []string
	_ = json.Unmarshal(params["loras"], &loras)
	for _, lora := range loras {
		name, _, _ := strings.Cut(lora, ":")
		input.LoRAs = append(input.LoRAs, name)
	}
	for _, ref := range job.References {
		input.ReferenceIDs = append(input.ReferenceIDs, ref.ID)
	}
	draft, err := s.assist(ctx, a, input)
	if err != nil {
		return enhancement{}, err
	}
	out := enhancement{prompt: strings.TrimSpace(draft.Text)}
	if out.prompt == "" {
		return enhancement{}, errReply
	}
	if strings.TrimSpace(negative) == "" {
		return out, nil
	}
	instruction, text := tidyNegative, negative
	if style != tidyStyle {
		data, _ := json.Marshal(map[string]string{"prompt": out.prompt, "negativePrompt": negative})
		instruction, text = extendNegative, string(data)
	}
	written, err := writeAs(ctx, s, a, writer, written(instruction, text), func(reply *struct{ Text string }) string {
		if reply.Text = strings.TrimSpace(reply.Text); reply.Text == "" {
			return `Your reply had no "text".`
		}
		return ""
	})
	out.negative = written.Text
	return out, err
}
