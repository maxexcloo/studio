package radiance

import (
	"cmp"
	"context"
	"log/slog"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// uncensoredSuffix ends the ID of a cloud model's uncensored version.
const uncensoredSuffix = "-uncensored"

type preferredKey struct{}

// WithPreferred has the assistant's calls made with ctx try model first, the account's own (Prefers).
func WithPreferred(ctx context.Context, model Model) context.Context {
	return context.WithValue(ctx, preferredKey{}, model)
}

type versionsKey struct{}

// WithVersions has the Vision model read images made with ctx as its uncensored version
// (settings.UncensoredVersions), where that is on Radiance.
func WithVersions(ctx context.Context, versions map[string]string) context.Context {
	return context.WithValue(ctx, versionsKey{}, versions)
}

func versionOf(ctx context.Context, model string) string {
	versions, _ := ctx.Value(versionsKey{}).(map[string]string)
	return versions[model]
}

// why is why the account's writer is this model.
func (m Model) why() statistics.ModelReason { return cmp.Or(m.Why, statistics.ReasonUncensored) }

// Preferred is the model WithPreferred named, unless it is out or is Radiance's and the call is
// background work while someone is here.
func (a *Assistant) Preferred(ctx context.Context) Model {
	model, _ := ctx.Value(preferredKey{}).(Model)
	if model.ID == "" || a.resting(model.ID) || !modelnames.IsCloud(model.ID) && a.here(ctx) {
		return Model{}
	}
	return model
}

// localPreferred is the model WithPreferred named where it is one of models, open on Radiance, or
// loaded for a person who waits.
func (a *Assistant) localPreferred(ctx context.Context, models []Model, waiting bool) (Model, bool) {
	own, _ := ctx.Value(preferredKey{}).(Model)
	if own.ID == "" || !waiting && a.here(ctx) {
		return Model{}, false
	}
	i := slices.IndexFunc(models, func(m Model) bool { return m.ID == own.ID && (waiting || m.State == "resident") })
	if i < 0 {
		return Model{}, false
	}
	m := models[i]
	m.Why = own.Why
	return m, true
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
	if !out || !modelnames.IsCloud(model) {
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
	Catalogue(ctx context.Context, db *models.Store, account accounts.Account) ([]Model, error)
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

// Prefers is the text model an account's writing goes to before Studio's, with why: for a person, the
// account's own Text, and for an account that prefers uncensored models the uncensored version of that
// or of Studio's, which is all background work takes from it. A cloud one is ready while it isn't out,
// and one on Radiance while it is open or can load for a person. A preset's fallback
// stands in for its model, set up the same. It is empty where Studio's own writes.
func (a *Assistant) Prefers(ctx context.Context, client Catalogue, chosen *settings.Store, db *models.Store, account accounts.Account) Model {
	if a == nil {
		return Model{}
	}
	prefs, err := chosen.Preferences(ctx, account.ID)
	if err != nil {
		slog.Warn("Studio could not read an account's text model", "error", err)
		return Model{}
	}
	versions, err := chosen.UncensoredVersions(ctx, account)
	if err != nil {
		slog.Warn("Studio could not read the uncensored versions of its text models", "error", err)
	}
	ctx = WithAccount(ctx, account)
	person := ctx.Value(backgroundKey{}) == nil && !steady(ctx)
	version := func(model string) Model {
		m := a.ready(ctx, client, db, account, versions[model], person)
		m.Why = statistics.ReasonUncensored
		return m
	}
	if prefs.TextModel != nil && person {
		id, preset := a.chosen(ctx, *prefs.TextModel)
		if m := version(id); m.ID != "" && preset == nil {
			return m
		}
		m := a.ready(ctx, client, db, account, id, true)
		if m.ID == "" && preset != nil {
			id, preset = preset.FallbackModel, preset.Backup()
			m = a.ready(ctx, client, db, account, id, true)
		}
		if m.ID != "" {
			m.Preset, m.Why = preset, statistics.ReasonAccount
			return m
		}
	}
	usual, preset, _ := a.pick(ctx)
	if preset != nil {
		return Model{}
	}
	if m := version(usual); m.ID != "" {
		return m
	}
	return Model{}
}

// ready is the text model an ID names where it can write for the account now, or empty. One on
// Radiance is ready while open, or with loads whenever it is listed.
func (a *Assistant) ready(ctx context.Context, client Catalogue, db *models.Store, account accounts.Account, id string, loads bool) Model {
	switch {
	case id == "":
	case modelnames.IsCloud(id):
		if a.CloudChat != nil && a.CloudModels != nil && account.Access.Features["cloudModels"] && !a.resting(id) {
			return a.listed(ctx, id)
		}
	default:
		models, err := client.Catalogue(ctx, db, account)
		if err != nil {
			slog.Warn("Studio could not list Radiance's text models", "error", err)
		}
		if i := slices.IndexFunc(models, func(m Model) bool { return m.ID == id && m.Capabilities.Chat && (loads || m.State == "resident") }); i >= 0 {
			return models[i]
		}
	}
	return Model{}
}
