package learnt

import (
	"context"
	"log/slog"

	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// everyModel reads the whole catalogue: facts describe what an account made, whatever it may use now.
var everyModel = accounts.Account{Access: accounts.Access{AllModels: true, Features: map[string]bool{"uncensoredModels": true}}}

// ReadFacts reads the facts of every model Radiance lists and every LoRA.
func ReadFacts(ctx context.Context, deps plugin.Services) (taste.Facts, error) {
	f := taste.Facts{Families: map[string]string{}, ModelTraits: map[string][]string{}}
	loras, err := loras.Load(ctx, deps.Store)
	if err != nil {
		return f, err
	}
	f.Role = func(name string) string { return string(loras.Of(name).Role) }
	if deps.Cloud != nil && deps.Cloud.Kind != nil {
		f.Listed = func(model string) bool { return deps.Cloud.Kind(model) != "" }
	}
	// While Radiance doesn't answer, no model has a family or traits to match, so the log says likes and rules about
	// them don't hold.
	models, err := deps.Radiance.Catalogue(ctx, deps.Store.Models, everyModel)
	if err != nil {
		if ctx.Err() == nil {
			slog.Warn("Taste knows no model's family or traits while Radiance can't be read, so nothing liked or ruled out by them counts", "error", err)
		}
		return f, nil
	}
	cards, err := modelrecords.Capabilities(ctx, deps.Store, models)
	if err != nil {
		return f, err
	}
	uncensored, err := deps.Store.Models.RestrictedModels(ctx)
	if err != nil {
		return f, err
	}
	// A pool's members share its restriction.
	pooled := map[string]bool{}
	for _, m := range models {
		for _, member := range m.Pool {
			pooled[member] = pooled[member] || uncensored.Has(m.ID)
		}
	}
	for _, m := range models {
		f.Families[m.ID] = m.Metadata.FamilyName
		f.ModelTraits[m.ID] = []string{"censored"}
		if uncensored.Has(m.ID) || pooled[m.ID] {
			f.ModelTraits[m.ID][0] = "uncensored"
		}
		switch cards[m.ID].Speed {
		case settings.SpeedFast:
			f.ModelTraits[m.ID] = append(f.ModelTraits[m.ID], "fast")
		case settings.SpeedQuality:
			// Accounts' choices are saved by this trait's first name, slow; people see Quality.
			f.ModelTraits[m.ID] = append(f.ModelTraits[m.ID], "slow")
		}
	}
	return f, nil
}
