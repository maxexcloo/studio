package generation

import (
	"context"
	"slices"
	"sync"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// snapshot is what choosing models reads for an account, each part read once and only when wanted.
type snapshot struct {
	account  int64
	models   func() ([]radiance.Model, error)
	offered  func() ([]Offered, error)
	entries  func() ([]ModelEntry, error)
	defaults func() (defaultModels, error)
	withheld func() (map[string]bool, error)
	proven   map[string]func() (map[string]bool, error)
}

// Once is s reading Radiance's list, the Library's cards and the account's defaults once for every
// choice made with it, so the answers of one request agree and cost one read. It lasts as long as ctx.
func (s Service) Once(ctx context.Context, a accounts.Account) Service {
	if s.kept != nil && s.kept.account == a.ID {
		return s
	}
	fresh := s
	fresh.kept = nil
	kept := &snapshot{account: a.ID}
	s.kept = kept
	kept.models = sync.OnceValues(func() ([]radiance.Model, error) { return fresh.Models(ctx, a) })
	kept.offered = sync.OnceValues(func() ([]Offered, error) { return fresh.offer(ctx, a, kept.models) })
	kept.entries = sync.OnceValues(func() ([]ModelEntry, error) { return listEntries(kept.models, kept.offered) })
	// Its defaults check what runs against the same entries.
	kept.defaults = sync.OnceValues(func() (defaultModels, error) {
		prefs, err := s.Store.Settings.Preferences(ctx, a.ID)
		if err != nil {
			return defaultModels{}, err
		}
		return s.defaultsOver(ctx, a, prefs)
	})
	kept.withheld = sync.OnceValues(func() (map[string]bool, error) { return fresh.withheld(ctx) })
	kept.proven = map[string]func() (map[string]bool, error){}
	for _, kind := range []string{"image", "video"} {
		kept.proven[kind] = sync.OnceValues(func() (map[string]bool, error) { return fresh.proven(ctx, kind) })
	}
	return s
}

// Models is Radiance's list for the account.
func (s Service) Models(ctx context.Context, a accounts.Account) ([]radiance.Model, error) {
	if s.kept != nil && s.kept.account == a.ID {
		return s.kept.models()
	}
	return s.Radiance.Catalogue(ctx, s.Store.Models, a)
}

// Offered are the models the account is offered, without the members of a pool.
func (s Service) Offered(ctx context.Context, a accounts.Account) ([]Offered, error) {
	return s.Once(ctx, a).kept.offered()
}

// entries is catalogue without the defaults, which are chosen among them. The caller may change what
// it is given.
func (s Service) entries(ctx context.Context, a accounts.Account, kind string) ([]ModelEntry, error) {
	all, err := s.Once(ctx, a).kept.entries()
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(append([]ModelEntry{}, all...), func(e ModelEntry) bool {
		return kind != "" && e.Capabilities.Kind != kind && !(kind == "chat" && e.Chat)
	}), nil
}

// withheld are the models turned off or that no administrator has reviewed.
func (s Service) withheld(ctx context.Context) (map[string]bool, error) {
	if s.kept != nil {
		return s.kept.withheld()
	}
	return s.Store.Models.Withheld(ctx, "models")
}

// proven are the models of a kind that a job recently finished on.
func (s Service) proven(ctx context.Context, kind string) (map[string]bool, error) {
	if s.kept != nil && s.kept.proven[kind] != nil {
		return s.kept.proven[kind]()
	}
	return s.Store.Jobs.Proven(ctx, kind)
}
