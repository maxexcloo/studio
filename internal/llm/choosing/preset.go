package choosing

import (
	"context"
	"errors"
	"log/slog"
	"slices"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// Choice is a model chosen to write or read images, with what chose it.
type Choice struct {
	radiance.Model
	// Preset is the preset that chose the model, or nil where it was named itself.
	Preset *asking.Preset `json:"-"`
	// Why is why the account's writer is this model (Assistant.Prefers).
	Why statistics.ModelReason `json:"-"`
}

// Named is what names the model to a writer: the preset that chose it, else its ID.
func (c Choice) Named() string {
	if c.Preset != nil {
		return c.Preset.ID
	}
	return c.ID
}

type accountKey struct{}

// WithAccount says whom the assistant's calls made with ctx write for, whose access decides the
// presets they may use. Without one a call has no uncensored preset.
func WithAccount(ctx context.Context, a accounts.Account) context.Context {
	return context.WithValue(ctx, accountKey{}, a)
}

func accountOf(ctx context.Context) accounts.Account {
	a, _ := ctx.Value(accountKey{}).(accounts.Account)
	return a
}

// chosen is the model a setting comes to, with the preset where it names one. A preset that is gone
// or, like a model, that the call's account may not use counts as unset.
func (a *Assistant) chosen(ctx context.Context, id string) (string, *asking.Preset) {
	if !settings.IsPreset(id) {
		if account := accountOf(ctx); id != "" && account.ID != 0 && !account.Access.Features["uncensoredModels"] &&
			(models.NamedUncensored(id) || a.Restricted != nil && a.Restricted(ctx, id)) {
			return "", nil
		}
		return id, nil
	}
	if a.Presets == nil {
		return "", nil
	}
	p, err := a.Presets(ctx, accountOf(ctx), id)
	if err != nil {
		if !errors.Is(err, settings.ErrPreset) {
			slog.Warn("Studio could not read a text model preset", "error", err)
		}
		return "", nil
	}
	return p.Model, &asking.Preset{ID: id, ChatPreset: p}
}

// preset is the preset model was chosen by for the call (For), or nil where a setting names the
// model itself or the assistant picked another.
func (a *Assistant) preset(ctx context.Context, model string) *asking.Preset {
	if own, _ := ctx.Value(preferredKey{}).(Choice); own.Preset != nil && own.ID == model {
		return own.Preset
	}
	if usual, p, _ := a.pick(ctx); p != nil && usual == model {
		return p
	}
	return nil
}

// Named is what names model for a later call to write as this one would: the preset it was chosen
// by, else its own ID.
func (a *Assistant) Named(ctx context.Context, model string) string {
	if p := a.preset(ctx, model); p != nil {
		return p.ID
	}
	return model
}

// Default is the Text model as set, which may be a preset's ID, and the model it comes to; both are
// empty where it is unset or a preset the call's account may not use.
func (a *Assistant) Default(ctx context.Context) (id, model string) {
	id = a.text()
	if model, _ = a.chosen(ctx, id); model == "" {
		return "", ""
	}
	return id, model
}

// AsPreset has ask answer messages with model as the preset it was chosen by sets it up, turning to
// the preset's fallback where it fails or refuses (Try). Without a preset it only asks.
func (a *Assistant) AsPreset(ctx context.Context, model string, messages []radiance.ChatMessage, ask func(context.Context) (string, error)) (string, error) {
	return a.Try(ctx, a.preset(ctx, model), messages, ask)
}

// Try has ask answer messages with p's model under its setup, and then its fallback where that fails
// or refuses. The first failure stands where the fallback can't answer either.
func (a *Assistant) Try(ctx context.Context, p *asking.Preset, messages []radiance.ChatMessage, ask func(context.Context) (string, error)) (string, error) {
	if p == nil {
		return ask(ctx)
	}
	reply, err := ask(asking.WithPreset(ctx, p))
	if err == nil && !asking.Declined(radiance.WithoutThinking(reply), nil) {
		return reply, nil
	}
	if other, ok := a.Fallback(ctx, p, messages, err); ok {
		return other, nil
	}
	return reply, err
}

// Fallback answers messages with the preset's fallback model, under the same setup, after its own
// failed with why or refused. ok is false where it has none, or that one can't answer or refuses too,
// or can't read the messages' images. Background work leaves a Radiance one to whoever is here.
func (a *Assistant) Fallback(ctx context.Context, p *asking.Preset, messages []radiance.ChatMessage, why error) (reply string, ok bool) {
	model := p.FallbackModel
	if model == "" || ctx.Err() != nil {
		return "", false
	}
	slog.Info("A preset's fallback model writes", "job", asking.Job(ctx), "trace", radiance.Trace(ctx), "model", p.Model, "fallback", model, "error", why)
	ctx = asking.Because(asking.WithPreset(asking.Unfitted(ctx), p.Backup()), model, statistics.ReasonFallback)
	var err error
	switch {
	case modelnames.IsCloud(model):
		if slices.ContainsFunc(messages, func(m radiance.ChatMessage) bool { return len(m.Images) > 0 }) && !a.cloudReads(ctx, model) {
			return "", false
		}
		reply, ok, err = a.ask(asking.Fit(ctx, radiance.Model{ID: model}), model, false, statistics.ReasonFallback, messages)
	case a.LocalChat != nil && !a.here(ctx):
		reply, err = a.LocalChat(ctx, accountOf(ctx), model, messages)
		ok = err == nil
	}
	if err != nil || ok && asking.Declined(reply, nil) {
		slog.Warn("A preset's fallback model didn't answer either", "job", asking.Job(ctx), "trace", radiance.Trace(ctx), "model", model, "error", err)
		return "", false
	}
	return reply, ok
}

// cloudReads reports whether the gateway says a cloud model reads images.
func (a *Assistant) cloudReads(ctx context.Context, model string) bool {
	if a.CloudModels == nil {
		return false
	}
	models, err := a.CloudModels(ctx)
	return err == nil && radiance.ModelNamed(models, model).Capabilities.ImageInput
}

// LocalChat is Assistant.LocalChat on client: a chat model the account may use answers, loaded if
// need be, where it can read what it is shown.
func LocalChat(client *radiance.Client, db *models.Store) func(context.Context, accounts.Account, string, []radiance.ChatMessage) (string, error) {
	return func(ctx context.Context, account accounts.Account, model string, messages []radiance.ChatMessage) (string, error) {
		models, err := client.Catalogue(ctx, db, account)
		if err != nil {
			return "", err
		}
		m := radiance.ModelNamed(models, model)
		seeing := slices.ContainsFunc(messages, func(m radiance.ChatMessage) bool { return len(m.Images) > 0 })
		if !m.Capabilities.Chat || seeing && !m.Capabilities.ImageInput {
			return "", ErrNoModel
		}
		reply, err := asking.Begin(asking.Fit(ctx, m), m, asking.LoadLimit, false, func(ctx context.Context) (radiance.ChatMessage, error) {
			return asking.Ask(ctx, client, m.ID, messages, nil, nil)
		})
		return radiance.WithoutThinking(reply.Content), err
	}
}
