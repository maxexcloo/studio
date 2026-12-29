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

// WithPreferred has the assistant's calls made with ctx try model first, the account's
// uncensored one (Prefers).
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

// Answers reports whether a cloud model can be asked now: the gateway lists it and it isn't out.
func (a *Assistant) Answers(ctx context.Context, model string) bool {
	if a == nil {
		return true
	}
	return !a.resting(model) && (a.CloudModels == nil || a.listed(ctx, model).ID != "")
}

// listed is the cloud model the gateway lists by an ID, or empty.
func (a *Assistant) listed(ctx context.Context, model string) Model {
	models, err := a.CloudModels(ctx)
	if err != nil {
		slog.Warn("Studio could not list the cloud's text models", "error", err)
		return Model{}
	}
	if i := slices.IndexFunc(models, func(m Model) bool { return m.ID == model }); i >= 0 {
		return models[i]
	}
	return Model{}
}

// Prefers is the account's uncensored text model, its own over Studio's, while it is ready to write:
// a cloud one that isn't out, or one open on Radiance. A preset's fallback stands in for its model,
// set up the same. It is empty where none is chosen or ready, or without Uncensored Models.
func (a *Assistant) Prefers(ctx context.Context, client Catalogue, db *store.Store, account store.Account) Model {
	if a == nil || !account.Access.Features["uncensoredModels"] {
		return Model{}
	}
	work, _, err := db.Work(ctx)
	if err != nil {
		slog.Warn("Studio could not read its uncensored text model", "error", err)
		return Model{}
	}
	prefs, err := db.Preferences(ctx, account.ID)
	if err != nil {
		slog.Warn("Studio could not read an account's uncensored text model", "error", err)
		return Model{}
	}
	id, preset := a.chosen(WithAccount(ctx, account), work.For(prefs).TextModelUncensored)
	if m := a.ready(ctx, client, db, account, id); m.ID != "" {
		m.Preset = preset
		return m
	}
	if preset == nil {
		return Model{}
	}
	m := a.ready(ctx, client, db, account, preset.FallbackModel)
	if m.ID != "" {
		m.Preset = preset.Backup()
	}
	return m
}

// ready is the text model an ID names where it can write for the account now, or empty.
func (a *Assistant) ready(ctx context.Context, client Catalogue, db *store.Store, account store.Account, id string) Model {
	switch {
	case id == "":
	case CloudModel(id):
		if a.CloudChat != nil && a.CloudModels != nil && account.Access.Features["cloudModels"] && !a.resting(id) {
			return a.listed(ctx, id)
		}
	default:
		models, err := client.Catalogue(ctx, db, account)
		if err != nil {
			slog.Warn("Studio could not list Radiance's text models", "error", err)
		}
		if i := slices.IndexFunc(models, func(m Model) bool { return m.ID == id && m.Capabilities.Chat && m.State == "resident" }); i >= 0 {
			return models[i]
		}
	}
	return Model{}
}
