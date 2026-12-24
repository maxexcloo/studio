package taste

import (
	"context"
	"slices"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

// everyModel reads the whole catalogue: facts describe what an account made, whatever it may use now.
var everyModel = store.Account{Access: store.Access{AllModels: true, Features: map[string]bool{"uncensoredModels": true}}}

// ReadFacts reads the facts of every model Radiance lists and every LoRA.
func ReadFacts(ctx context.Context, deps plugin.Services) (taste.Facts, error) {
	f := taste.Facts{Families: map[string]string{}, ModelTraits: map[string][]string{}}
	loras, err := library.LoadLoRAs(ctx, deps.Store)
	if err != nil {
		return f, err
	}
	f.Role = func(name string) string { return string(loras.Of(name).Role) }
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
