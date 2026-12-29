package radiance

import (
	"context"
	"log/slog"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

// uncensoredSuffix ends the ID of a cloud model's uncensored version.
const uncensoredSuffix = "-uncensored"

type preferredKey struct{}

// WithPreferred has the assistant's calls made with ctx try model first, for an account that
// prefers uncensored writing.
func WithPreferred(ctx context.Context, model Model) context.Context {
	return context.WithValue(ctx, preferredKey{}, model)
}

// Preferred is the model WithPreferred named, unless it is out or is Radiance's and the call is
// background work while someone is here.
func (a *Assistant) Preferred(ctx context.Context) Model {
	model, _ := ctx.Value(preferredKey{}).(Model)
	if model.ID == "" || a.resting(model.ID) || !CloudModel(model.ID) && a.here(ctx) {
		return Model{}
	}
	return model
}

// localPreferred is the model WithPreferred named where it is one of models, open on Radiance.
func (a *Assistant) localPreferred(ctx context.Context, models []Model, waiting bool) (Model, bool) {
	own, _ := ctx.Value(preferredKey{}).(Model)
	if own.ID == "" || !waiting && a.here(ctx) {
		return Model{}, false
	}
	i := slices.IndexFunc(models, func(m Model) bool { return m.ID == own.ID && m.State == "resident" })
	if i < 0 {
		return Model{}, false
	}
	return models[i], true
}

func (a *Assistant) resting(model string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return time.Now().Before(a.until[model])
}

// Rest rests a cloud model a call outside the assistant found out, as its own calls do, and
// reports whether err is an outage.
func (a *Assistant) Rest(model string, err error) bool {
	rest, out := cloudOut(err)
	if !out || !CloudModel(model) {
		return false
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.until == nil {
		a.until = map[string]time.Time{}
	}
	a.until[model] = time.Now().Add(rest)
	return true
}

// Catalogue lists the Radiance models an account may use, as Client does.
type Catalogue interface {
	Catalogue(ctx context.Context, db *store.Store, account store.Account) ([]Model, error)
}

// Uncensored is the uncensored text model ready to write for the account: its text default or
// assistant.model where that is one, or that model's uncensored version, else the cloud's first, as
// the owner prefers the cloud for all writing, else one open on Radiance. It is empty without one or
// without Uncensored Models.
func (a *Assistant) Uncensored(ctx context.Context, client Catalogue, db *store.Store, account store.Account) (Model, error) {
	if a == nil || !account.Access.Features["uncensoredModels"] {
		return Model{}, nil
	}
	work, _, err := db.Work(ctx)
	if err != nil {
		return Model{}, err
	}
	prefs, err := db.Preferences(ctx, account.ID)
	if err != nil {
		return Model{}, err
	}
	restricted, err := db.RestrictedModels(ctx)
	if err != nil {
		return Model{}, err
	}
	withheld, err := db.Withheld(ctx, "models")
	if err != nil {
		return Model{}, err
	}
	var ready, open []Model
	models, err := client.Catalogue(ctx, db, account)
	if err != nil {
		slog.Warn("Studio could not list Radiance's uncensored text models", "error", err)
	}
	for _, m := range models {
		if m.Capabilities.Chat && !m.Member && m.State == "resident" && restricted.Has(m.ID) {
			open = append(open, m)
		}
	}
	if a.CloudChat != nil && a.CloudModels != nil && account.Access.Features["cloudModels"] {
		models, err := a.CloudModels(ctx)
		if err != nil {
			slog.Warn("Studio could not list the cloud's uncensored text models", "error", err)
		}
		for _, m := range models {
			if restricted.Has(m.ID) && !a.resting(m.ID) {
				ready = append(ready, m)
			}
		}
	}
	ready = append(ready, open...)
	named := func(id string) (Model, bool) {
		i := slices.IndexFunc(ready, func(m Model) bool { return m.ID == id })
		if i < 0 {
			return Model{}, false
		}
		return ready[i], true
	}
	ctx = WithAccount(ctx, account)
	for _, set := range []string{work.For(prefs).TextModel, a.Model} {
		id, preset := a.chosen(ctx, set)
		if m, ok := named(id); ok {
			m.Preset = preset
			return m, nil
		}
		// A preset that falls back on one writes with it first, set up the same.
		if preset != nil {
			if m, ok := named(preset.FallbackModel); ok {
				m.Preset = preset.Backup()
				return m, nil
			}
		}
		if m, ok := named(id + uncensoredSuffix); ok && !withheld[m.ID] {
			return m, nil
		}
	}
	// Studio's own pick never lands on a model no administrator has reviewed.
	for _, m := range ready {
		if !withheld[m.ID] {
			return m, nil
		}
	}
	return Model{}, nil
}

// Prefers is Uncensored for an account that turned on uncensored writing, else empty.
func (a *Assistant) Prefers(ctx context.Context, client Catalogue, db *store.Store, account store.Account) Model {
	if a == nil || !account.Access.Features["uncensoredModels"] {
		return Model{}
	}
	prefs, err := db.Preferences(ctx, account.ID)
	if err != nil || prefs.UncensoredWriting == nil || !*prefs.UncensoredWriting {
		return Model{}
	}
	model, err := a.Uncensored(ctx, client, db, account)
	if err != nil {
		slog.Warn("Studio could not choose an uncensored text model", "error", err)
	}
	return model
}
