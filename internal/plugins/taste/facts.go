package taste

import (
	"context"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// Facts are what Radiance's cards and the Library say of models and LoRAs, for references that
// name them broadly: a model's family ("families") and whether it is uncensored and fast
// ("traits"), and a LoRA's role ("roles").
type Facts struct {
	// Families is each model's family key, as its card names it.
	Families map[string]string
	// ModelTraits are each model's own traits of TraitPairs: uncensored or censored, and fast or
	// slow for one whose card gives a speed.
	ModelTraits map[string][]string
	LoRAs       library.LoRAs
}

// everyModel reads the whole catalogue: facts describe what an account made, whatever it may use now.
var everyModel = store.Account{Access: store.Access{AllModels: true, Features: map[string]bool{"uncensoredModels": true}}}

// ReadFacts reads the facts of every model Radiance lists and every LoRA.
func ReadFacts(ctx context.Context, deps plugin.Services) (Facts, error) {
	f := Facts{Families: map[string]string{}, ModelTraits: map[string][]string{}}
	var err error
	if f.LoRAs, err = library.LoadLoRAs(ctx, deps.Store); err != nil {
		return f, err
	}
	// While Radiance doesn't answer, no model has a family or traits to match.
	models, err := deps.Radiance.Catalogue(ctx, deps.Store, everyModel)
	if err != nil {
		return f, nil
	}
	cards, err := library.Capabilities(ctx, deps.Store, models)
	if err != nil {
		return f, err
	}
	uncensored, err := deps.Store.RestrictedModels(ctx)
	if err != nil {
		return f, err
	}
	for _, m := range models {
		// A pool's members share its restriction.
		for _, member := range m.Pool {
			uncensored[member] = uncensored[member] || uncensored[m.ID]
		}
	}
	for _, m := range models {
		f.Families[m.ID] = m.Metadata.FamilyName
		f.ModelTraits[m.ID] = []string{"censored"}
		if uncensored[m.ID] {
			f.ModelTraits[m.ID][0] = "uncensored"
		}
		if card := cards[m.ID]; card.Generates() {
			speed := "slow"
			if slices.Index(queue.Tiers, card.Tier(0)) < slices.Index(queue.Tiers, "standard") {
				speed = "fast"
			}
			f.ModelTraits[m.ID] = append(f.ModelTraits[m.ID], speed)
		}
	}
	return f, nil
}

// family is a model's family: its card's, or the cloud generation models' own.
func (f Facts) family(model string) string {
	if strings.HasPrefix(model, radiance.CloudFamily+"-") {
		return radiance.CloudFamily
	}
	return f.Families[model]
}

// traits are a model's own traits: its card's, or censored for a cloud generation model, which
// its provider moderates.
func (f Facts) traits(model string) []string {
	if f.family(model) == radiance.CloudFamily {
		return []string{"censored"}
	}
	return f.ModelTraits[model]
}

// resultTraits are the broad traits of a result made on model with loras: whether it loaded
// LoRAs, whether a cloud generation model made it, then the model's own.
func (f Facts) resultTraits(model string, loras []string) []string {
	out := []string{"no-loras", "local"}
	if len(loras) > 0 {
		out[0] = "loras"
	}
	if f.family(model) == radiance.CloudFamily {
		out[1] = "cloud"
	}
	return append(out, f.traits(model)...)
}

// roles are the roles of a result's LoRAs.
func (f Facts) roles(loras []string) []string {
	var out []string
	for _, name := range loras {
		out = append(out, string(f.LoRAs.Of(name).Role))
	}
	return out
}

// ModelLean is how much to favour a model: its own Lean times its family's and each of its traits'.
func (s Steering) ModelLean(f Facts, model string) float64 {
	lean := s.Lean("models", model) * s.Lean("families", f.family(model))
	for _, t := range f.traits(model) {
		lean *= s.TraitLean(t)
	}
	return lean
}

// LoRALean is how much to favour a LoRA: its own Lean times its role's.
func (s Steering) LoRALean(f Facts, name string) float64 {
	return s.Lean("loras", name) * s.Lean("roles", string(f.LoRAs.Of(name).Role))
}
