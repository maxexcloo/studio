package choosing

import (
	"context"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Chosen writes with the text model a person chose for one piece of work, such as their prompt ideas.
type Chosen struct {
	Writers
	Account accounts.Account
	Model   string
	// Preset is what the model was chosen with, nil for the model alone.
	Preset *asking.Preset
	// ByCloud asks a cloud model; nil for one on Radiance.
	ByCloud func(ctx context.Context, model string, messages []radiance.ChatMessage) (string, error)
}

// asPreset has call answer as the preset sets it up, then its fallback, which goes without the
// references where it can't read them.
func (c Chosen) asPreset(ctx context.Context, messages []radiance.ChatMessage, call func(context.Context) (string, error)) (string, error) {
	reply, err := c.Assistant.Try(ctx, c.Preset, messages, call)
	if c.Preset == nil || len(messages[1].Images) == 0 || err == nil && !asking.Declined(reply, nil) {
		return reply, err
	}
	blind := slices.Clone(messages)
	blind[1].Images = nil
	if other, ok := c.Assistant.Fallback(ctx, c.Preset, blind, err); ok {
		return other, nil
	}
	return reply, err
}

// Ask answers messages with the chosen model, or the assistant's while it is away.
func (c Chosen) Ask(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
	if c.ByCloud != nil {
		reply, err := c.asPreset(ctx, messages, func(ctx context.Context) (string, error) {
			return c.ByCloud(ctx, c.Model, messages)
		})
		if !c.ownOut(ctx, c.Account, c.Model, err) {
			return reply, err
		}
		models, _ := c.Radiance.Catalogue(ctx, c.Models, c.Account)
		return c.Assistant.AnswerFrom(ctx, c.Radiance, models, messages)
	}
	// A local model answers without reasoning first and in a JSON object where its card offers
	// them; one the catalogue can't list now answers as it is. The cloud answers for one that
	// isn't loaded, unless it is out.
	models, _ := c.Radiance.Catalogue(ctx, c.Models, c.Account)
	m := radiance.ModelNamed(models, c.Model)
	local := func(limit time.Duration, leave bool) (string, error) {
		return c.asPreset(ctx, messages, func(ctx context.Context) (string, error) {
			reply, err := asking.Begin(asking.Fit(ctx, m), m, limit, leave, func(ctx context.Context) (radiance.ChatMessage, error) {
				return asking.Ask(ctx, c.Radiance, m.ID, messages, nil, nil)
			})
			return reply.Content, err
		})
	}
	if c.Account.Access.Features["cloudModels"] && !c.Assistant.CloudOut(ctx) {
		reply, err := local(asking.LocalWait, true)
		if err == nil || ctx.Err() != nil || asking.Declined("", err) {
			return reply, err
		}
		if reply, err = c.Assistant.AnswerFrom(ctx, c.Radiance, models, messages); err == nil || !c.Assistant.CloudOut(ctx) {
			return reply, err
		}
	}
	return local(asking.LoadLimit, false)
}
