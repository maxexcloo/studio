package writer

import (
	"context"
	"fmt"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Goal says what each prompt idea is for: the prompt it starts from, "" for none, and how many reference
// images the generation uses.
func Goal(prompt string, references int) string {
	goal := ""
	if prompt != "" {
		goal = "The request is a starting prompt: each idea keeps its subject and intent and takes it a way of its own."
	}
	if references > 0 {
		goal += fmt.Sprintf(" The generation also uses %d reference image(s), attached when you can see images: every idea is built around them, and a prompt may call them reference image 1 and so on.", references)
	}
	return goal
}

// Chosen writes with the text model a person chose for their prompt ideas.
type Chosen struct {
	*Service
	Account accounts.Account
	Model   string
	// Preset is what the model was chosen with, nil for the model alone.
	Preset *asking.Preset
	// Chat asks a cloud model; nil for one on Radiance.
	Chat func(ctx context.Context, model string, messages []radiance.ChatMessage) (string, error)
}

// asPreset has call answer as the preset sets it up, then its fallback, which goes without the
// references where it can't read them.
func (s Chosen) asPreset(ctx context.Context, messages []radiance.ChatMessage, call func(context.Context) (string, error)) (string, error) {
	reply, err := s.Assistant.Try(ctx, s.Preset, messages, call)
	if s.Preset == nil || len(messages[1].Images) == 0 || err == nil && !asking.Declined(reply, nil) {
		return reply, err
	}
	blind := slices.Clone(messages)
	blind[1].Images = nil
	if other, ok := s.Assistant.Fallback(ctx, s.Preset, blind, err); ok {
		return other, nil
	}
	return reply, err
}

// Ask answers messages with the chosen model, or the assistant's while it is away.
func (s Chosen) Ask(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
	if s.Chat != nil {
		reply, err := s.asPreset(ctx, messages, func(ctx context.Context) (string, error) {
			return s.Chat(ctx, s.Model, messages)
		})
		if !s.OwnWriterOut(ctx, s.Account, s.Model, err) {
			return reply, err
		}
		models, _ := s.Catalogue(ctx, s.Account)
		return s.assistantReply(ctx, models, messages)
	}
	// A local model answers without reasoning first and in a JSON object where its card offers
	// them; one the catalogue can't list now answers as it is. The cloud answers for one that
	// isn't loaded, unless it is out.
	models, _ := s.Catalogue(ctx, s.Account)
	m := radiance.ModelNamed(models, s.Model)
	local := func(limit time.Duration, leave bool) (string, error) {
		return s.asPreset(ctx, messages, func(ctx context.Context) (string, error) {
			reply, err := asking.Begin(asking.Fit(ctx, m), m, limit, leave, func(ctx context.Context) (radiance.ChatMessage, error) {
				return asking.Ask(ctx, s.Radiance, m.ID, messages, nil, nil)
			})
			return reply.Content, err
		})
	}
	if s.Account.Access.Features["cloudModels"] && !s.Assistant.CloudOut(ctx) {
		reply, err := local(asking.LocalWait, true)
		if err == nil || ctx.Err() != nil || asking.Declined("", err) {
			return reply, err
		}
		if reply, err = s.assistantReply(ctx, models, messages); err == nil || !s.Assistant.CloudOut(ctx) {
			return reply, err
		}
	}
	return local(asking.LoadLimit, false)
}
