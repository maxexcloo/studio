package chat

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

// A job's enhance request field names the Improve Prompt style its prompt is rewritten with just
// before it runs; "off", or no field once admitted, sends the prompt as written.
const enhanceOff = "off"

// asWritten marks a request whose prompt the assistant has just written, which needs no rewrite.
var asWritten = json.RawMessage(`"off"`)

// enhanceMemo keeps each rewrite for the jobs admitted together, so a run's jobs, a comparison's
// sides and a retry all send the same prompt.
type enhanceMemo struct {
	mu      sync.Mutex
	written map[enhanceKey]string
}

type enhanceKey struct {
	account, group       int64
	model, style, prompt string
}

// prepareEnhance settles a job's enhance field when it's admitted: the style it names, else the
// account's default, which is dropped when the style is gone or the prompt assistant isn't allowed.
func (s *service) prepareEnhance(ctx context.Context, a store.Account, _ store.Job, params map[string]json.RawMessage) error {
	var style, prompt string
	_ = json.Unmarshal(params["prompt"], &prompt)
	raw, chosen := params["enhance"]
	delete(params, "enhance")
	if chosen {
		if json.Unmarshal(raw, &style) != nil {
			return queue.ErrInvalidJob
		}
	} else if a.Access.Features["promptAssistant"] {
		preferences, err := s.Store.Preferences(ctx, a.ID)
		if err != nil {
			return err
		}
		style = preferences.Enhance
	}
	if style == "" || style == enhanceOff || strings.TrimSpace(prompt) == "" {
		return nil
	}
	if chosen && !a.Access.Features["promptAssistant"] {
		return store.FeatureError("promptAssistant")
	}
	if _, err := s.style(ctx, a, "improve", style); err != nil {
		if !chosen && errors.Is(err, library.ErrStyle) {
			return nil
		}
		return queue.FieldError{Field: "request.enhance", Err: err}
	}
	params["enhance"], _ = json.Marshal(style)
	return nil
}

// enhance rewrites the prompt of a job that names an Improve Prompt style, with the model's
// prompting guide, just before it runs.
func (s *service) enhance(ctx context.Context, a store.Account, job store.Job, params map[string]json.RawMessage) error {
	var style, prompt string
	if json.Unmarshal(params["enhance"], &style) != nil || style == "" || json.Unmarshal(params["prompt"], &prompt) != nil {
		return nil
	}
	key := enhanceKey{a.ID, cmp.Or(job.GroupID, job.ID), job.Model, style, prompt}
	s.enhanced.mu.Lock()
	written, ok := s.enhanced.written[key]
	s.enhanced.mu.Unlock()
	if !ok {
		writer, err := s.writer(ctx, a, "")
		if err != nil {
			return err
		}
		input := assistantInput{Action: "rewrite", Model: writer, Prompt: prompt, TemplateID: style}
		// Cloud models have no prompting guide to follow.
		if !strings.HasPrefix(job.Kind, "cloud.") {
			input.GenerationModel = job.Model
		}
		var loras []string
		_ = json.Unmarshal(params["loras"], &loras)
		for _, lora := range loras {
			name, _, _ := strings.Cut(lora, ":")
			input.LoRAs = append(input.LoRAs, name)
		}
		if json.Unmarshal(params["referenceIds"], &input.ReferenceIDs) != nil {
			// A video's references carry their roles; the writer goes without them.
			input.ReferenceIDs = nil
		}
		draft, err := s.assist(ctx, a, input)
		if err != nil {
			return err
		}
		if written = strings.TrimSpace(draft.Text); written == "" {
			return errReply
		}
		s.enhanced.mu.Lock()
		if s.enhanced.written == nil || len(s.enhanced.written) > 500 {
			s.enhanced.written = map[enhanceKey]string{}
		}
		s.enhanced.written[key] = written
		s.enhanced.mu.Unlock()
	}
	params["prompt"], _ = json.Marshal(written)
	return nil
}
