package generation

import (
	"cmp"
	"context"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// The sources a ModelEntry names.
const (
	sourceLocal = "local"
	sourceCloud = "cloud"
)

// ModelEntry is a model as an assistant chooses among them.
type ModelEntry struct {
	ID string `json:"id"`
	// Source is where the model runs: local (Radiance) or cloud.
	Source string `json:"source"`
	// Family is the family whose LoRAs and prompting guide the model shares, empty when none is known.
	Family string `json:"family,omitempty"`
	// Tier is the model's class, fast or quality (Capabilities.Speed), as generate's tier takes it.
	Tier         string         `json:"tier,omitempty"`
	Capabilities capability.Set `json:"capabilities"`
	Edits        bool           `json:"editsImages,omitempty"`
	Chat         bool           `json:"chat,omitempty"`
	// Used is how many of the account's gallery items the model made, and LastUsedAt when it made
	// the newest (Unix milliseconds), which models adds.
	Used       int   `json:"used"`
	LastUsedAt int64 `json:"lastUsedAt,omitempty"`
	// Guides are Library's prompting guides for the model, which models adds when asked, written out
	// on the first model that follows them and named by that model's ID on the rest.
	Guides []string `json:"guides,omitempty"`
	// DefaultFor lists the kinds (image, edit, video, chat) the model is the account's default for,
	// and fast or quality where it is the one the account's Settings choose for that class.
	DefaultFor []string `json:"defaultFor,omitempty"`
	// Voices are the library voices a speech model offers, which generate's voice setting names
	// besides the model's own (Capabilities.BuiltInVoices).
	Voices []string `json:"voices,omitempty"`
	// kin is the model and the rest of its family, whose guides it follows without its own.
	kin []string
	// state is the model's place in Radiance's router, such as resident or failed.
	state string
	// name is the model as Studio's pickers show it.
	name string
	// rank is its finer tier within its class (capability.Tiers), which Studio's own pick orders by.
	rank string
}

// modelID is the ID of the entry people know as model, else model as given: an ID as written,
// then an ID or name that reads the same without case, spaces and punctuation, then one that
// holds it. Of several that match, such as a family's, it is the account's default, else a loaded
// one, else the first.
func modelID(entries []ModelEntry, model string) string {
	if slices.ContainsFunc(entries, func(e ModelEntry) bool { return e.ID == model }) {
		return model
	}
	want := squash(model)
	for _, matches := range []func(name string) bool{
		func(name string) bool { return name == want },
		func(name string) bool { return len(want) > 2 && strings.Contains(name, want) },
	} {
		var found []ModelEntry
		for _, entry := range entries {
			if matches(squash(entry.ID)) || matches(squash(entry.name)) {
				found = append(found, entry)
			}
		}
		for _, prefer := range []func(ModelEntry) bool{
			func(e ModelEntry) bool { return len(e.DefaultFor) > 0 },
			func(e ModelEntry) bool { return e.state == "resident" },
			func(ModelEntry) bool { return true },
		} {
			if i := slices.IndexFunc(found, prefer); i >= 0 {
				return found[i].ID
			}
		}
	}
	return model
}

// squash is a name's letters and digits in lower case.
func squash(name string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			return unicode.ToLower(r)
		}
		return -1
	}, name)
}

// Model is the ID Radiance serves for a generation model as an assistant named it, or why not,
// naming the listed models it resembles. A class (fast or quality) is the account's model for
// it; a cloud model, and no model, pass as given.
func (s Service) Model(ctx context.Context, a accounts.Account, kind, model string) (string, error) {
	if settings.IsSpeed(model) && (kind == "image" || kind == "video") {
		r, err := s.ResolveModel(ctx, a, Role(kind), model)
		return r.Model, err
	}
	if model == "" || s.Queue.ProviderOf(kind, model) == provenance.ProviderCloud {
		return model, nil
	}
	entries, err := s.catalogue(ctx, a, kind)
	if err != nil {
		return "", err
	}
	id := modelID(entries, model)
	return id, s.served(ctx, a, entries, kind, []string{id})
}

// served refuses local models Radiance doesn't list, naming the kind's listed ones they resemble.
// Admission lets any model through while it can't see Radiance's list, so a name an assistant
// wrote, or a default since renamed, would otherwise fail only once it ran. A model Radiance
// lists but hasn't opened yet has no kind, so it passes.
func (s Service) served(ctx context.Context, a accounts.Account, entries []ModelEntry, kind string, models []string) error {
	listed := func(entries []ModelEntry, unopened bool) func(string) bool {
		return func(model string) bool {
			return s.Queue.ProviderOf(kind, model) == provenance.ProviderCloud || slices.ContainsFunc(entries, func(e ModelEntry) bool {
				return e.ID == model && (!unopened || e.Capabilities.Kind == "unknown")
			})
		}
	}
	unknown := slices.DeleteFunc(slices.Clone(models), listed(entries, false))
	if len(unknown) == 0 {
		return nil
	}
	all, err := s.entries(ctx, a, "")
	if err != nil {
		return err
	}
	if unknown = slices.DeleteFunc(unknown, listed(all, true)); len(unknown) == 0 {
		return nil
	}
	return unknownModels(failures.ErrUnknownModel, entries, cmp.Or(kind, "generation"), unknown)
}

// unknownModels names the models the catalogue doesn't list and the listed ones they resemble, so
// a caller can retry with a real ID.
func unknownModels(err error, entries []ModelEntry, kind string, models []string) error {
	var problems []string
	for _, model := range models {
		if slices.ContainsFunc(entries, func(e ModelEntry) bool { return e.ID == model }) {
			continue
		}
		var near []string
		for _, e := range entries {
			if len(resembling(model, []string{e.ID, e.name})) > 0 {
				near = append(near, e.ID)
			}
		}
		near = near[:min(len(near), 5)]
		problem := fmt.Sprintf("there is no %s model %q", kind, model)
		if len(near) > 0 {
			problem += "; did you mean " + strings.Join(near, " or ") + "?"
		}
		problems = append(problems, problem)
	}
	if len(problems) == 0 {
		return err
	}
	return invalid(strings.Join(problems, "; ") + "; use an id from the models tool")
}

// resembling are up to five of candidates that contain want or that want contains, ignoring case.
func resembling(want string, candidates []string) []string {
	var near []string
	want = strings.ToLower(want)
	for _, c := range candidates {
		if lower := strings.ToLower(c); c != "" && (strings.Contains(lower, want) || strings.Contains(want, lower)) {
			near = append(near, c)
		}
	}
	return near[:min(len(near), 5)]
}

// catalogue lists the account's Radiance models of a kind, or every kind when empty, with what each
// is the default for.
func (s Service) catalogue(ctx context.Context, a accounts.Account, kind string) ([]ModelEntry, error) {
	s = s.Once(ctx, a)
	out, err := s.entries(ctx, a, kind)
	if err != nil {
		return nil, err
	}
	chosen, err := s.defaults(ctx, a)
	if err != nil {
		return nil, err
	}
	for i, m := range out {
		out[i].DefaultFor = chosen.roles(m.Capabilities.Kind, m.ID)
	}
	return out, nil
}

// Offered is a model of Radiance's as Studio offers it: by its Library name, with what its card says
// the account may do with it.
type Offered struct {
	Model        radiance.Model
	Name         string
	Capabilities capability.Set
}

// offer is Radiance's list as the account is offered it.
func (s Service) offer(ctx context.Context, a accounts.Account, list func() ([]radiance.Model, error)) ([]Offered, error) {
	models, err := list()
	if err != nil {
		return nil, err
	}
	names, err := modelrecords.Names(ctx, s.Store)
	if err != nil {
		return nil, err
	}
	cards, err := modelrecords.Capabilities(ctx, s.Store, models)
	if err != nil {
		return nil, err
	}
	out := make([]Offered, 0, len(models))
	for _, m := range models {
		if m.Member {
			continue
		}
		card := cards[m.ID]
		if !a.Access.Features["promptAssistant"] {
			card = card.WithoutParts()
		}
		out = append(out, Offered{m, modelrecords.Name(m, names[m.ID]), card})
	}
	return out, nil
}

// listEntries are the models offered, as an assistant chooses among them.
func listEntries(list func() ([]radiance.Model, error), offer func() ([]Offered, error)) ([]ModelEntry, error) {
	models, err := list()
	if err != nil {
		return nil, err
	}
	offered, err := offer()
	if err != nil {
		return nil, err
	}
	out := []ModelEntry{}
	for _, o := range offered {
		m, card := o.Model, o.Capabilities
		entry := ModelEntry{ID: m.ID, Source: sourceLocal, Family: radiance.FamilyOf(models, m.ID), Capabilities: card, Edits: m.Capabilities.ImageEdit, Chat: m.Capabilities.Chat, kin: radiance.Kin(models, m.ID), state: m.State,
			name: o.Name}
		if card.Generates() {
			entry.Tier, entry.rank = card.Speed, card.Tier(0)
		}
		out = append(out, entry)
	}
	return out, nil
}

// cardOf is what a model of the entries, or of the cloud's, can do.
func (s Service) cardOf(entries []ModelEntry, model string) capability.Set {
	if i := slices.IndexFunc(entries, func(e ModelEntry) bool { return e.ID == model }); i >= 0 {
		return entries[i].Capabilities
	}
	if s.Cloud != nil && s.Cloud.Generation != nil {
		card, _ := s.Cloud.Generation(model)
		return card
	}
	return capability.Set{}
}

// cloudModels are the cloud generation models of kind, or every kind when empty, that the account
// may use.
func (s Service) cloudModels(ctx context.Context, a accounts.Account, kind string) ([]ModelEntry, error) {
	if !a.Access.Features["cloudModels"] || s.Cloud == nil || s.Cloud.GenerationModels == nil {
		return nil, nil
	}
	ids, err := s.Cloud.GenerationModels(ctx)
	if err != nil {
		slog.Warn("List cloud generation models", "error", err)
		return nil, nil
	}
	chosen, err := s.defaults(ctx, a)
	if err != nil {
		return nil, err
	}
	var restricted *models.Restricted
	if !a.Access.Features["uncensoredModels"] {
		var err error
		if restricted, err = s.Store.Models.RestrictedModels(ctx); err != nil {
			return nil, err
		}
	}
	out := []ModelEntry{}
	for _, id := range ids {
		card, _ := s.Cloud.Generation(id)
		if kind != "" && card.Kind != kind {
			continue
		}
		if restricted.Has(id) {
			continue
		}
		entry := ModelEntry{ID: id, Source: sourceCloud, Family: modelnames.CloudFamilyOf(id), Tier: card.Speed, Capabilities: card, Edits: card.Edit, kin: radiance.Kin(nil, id), name: modelnames.FromCloudID(id)}
		entry.DefaultFor = chosen.roles(card.Kind, id)
		out = append(out, entry)
	}
	return out, nil
}

// ListModels lists the models of kind, or every kind when empty, that the account may choose from,
// with how often it used each and, where asked, their prompting guides.
func (s Service) ListModels(ctx context.Context, a accounts.Account, kind string, guided bool) ([]ModelEntry, error) {
	s = s.Once(ctx, a)
	models, err := s.catalogue(ctx, a, kind)
	if err != nil {
		return nil, err
	}
	cloud, err := s.cloudModels(ctx, a, kind)
	if err != nil {
		return nil, err
	}
	// A model turned off or that no administrator has reviewed isn't offered to choose from.
	withheld, err := s.withheld(ctx)
	if err != nil {
		return nil, err
	}
	// Nor is one generate would refuse for the account's Taste.
	never, facts, err := s.never(ctx, a)
	if err != nil {
		return nil, err
	}
	models = slices.DeleteFunc(append(models, cloud...), func(m ModelEntry) bool {
		return withheld[m.ID] || m.Capabilities.Kind != "chat" && neverModel(never, facts, m.ID)
	})
	uses, err := s.Store.Items.ModelUses(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	first := map[string]string{}
	for i, m := range models {
		models[i].Used, models[i].LastUsedAt = uses[m.ID].Count, uses[m.ID].LastAt
		if guided {
			// Read because the person asks about it, whatever a chat's prompts follow.
			guides, err := guides.Texts(guides.Following(ctx, true), s.Store, a, m.kin)
			if err != nil {
				return nil, err
			}
			// An MCP conversation that read a guide writes to it, so generate needn't adapt its prompts.
			if len(guides) > 0 && jobrequest.From(ctx).Kind == "mcp" {
				guidesSent.Lock()
				guidesSent.at[s.guideSentKey(ctx, a, guides)] = time.Now()
				guidesSent.Unlock()
			}
			key := strings.Join(guides, "\x00")
			if id, seen := first[key]; seen && key != "" {
				guides = []string{"Same as " + id}
			} else {
				first[key] = m.ID
			}
			models[i].Guides = guides
		}
		if m.Capabilities.VoiceLibrary {
			if voices, err := s.Radiance.Voices(ctx, m.ID); err == nil {
				models[i].Voices = voices
			} else {
				slog.Warn("List audio voices", "model", m.ID, "error", err)
			}
		}
	}
	return models, nil
}

// ModelTimes is how long each media model the account may use usually takes, from Studio's own
// finished jobs.
func (s Service) ModelTimes(ctx context.Context, a accounts.Account) (map[string]float64, error) {
	times, err := s.Store.Statistics.TypicalTimes(ctx)
	if err != nil {
		return nil, err
	}
	var restricted *models.Restricted
	if !a.Access.Features["uncensoredModels"] {
		if restricted, err = s.Store.Models.RestrictedModels(ctx); err != nil {
			return nil, err
		}
	}
	for model := range times {
		if !a.AllowsModel(model) || restricted.Has(model) {
			delete(times, model)
		}
	}
	return times, nil
}
