package core

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// CloudHeld reports whether Dream keeps its work off the cloud, and until when: with no cloud model
// chosen, where the provider reports no quota, or once it has used Stops Cloud At of it.
func (s *Service) CloudHeld(ctx context.Context, state wire.AccountState) (bool, time.Time) {
	if !state.CloudAllowed || s.Cloud == nil || s.Cloud.Quota == nil ||
		len(s.ModelsFor(ctx, "image", provenance.ProviderCloud))+len(s.ModelsFor(ctx, "video", provenance.ProviderCloud)) == 0 {
		return true, time.Time{}
	}
	used, resets, ok := s.Cloud.Quota(ctx)
	return !ok || used >= float64(s.StopsCloud), resets
}

// RadianceModels is Radiance's catalogue as one step reads it, once, with the models' cards and
// Library names.
type RadianceModels struct {
	Account    accounts.Account
	OthersBusy bool
	Listed     []radiance.Model
	Cards      map[string]capability.Set
	named      map[string]string
	withheld   map[string]bool
	// Resting are the chosen kind's models Dream sets aside, until when.
	Resting map[string]time.Time
}

// Selectable is a kind's configured models that Radiance offers now, or with none configured every
// model of the kind Radiance offers that a reviewed, enabled Library model record names, each pool once
// rather than its members. While anyone's own work on Radiance waits or runs, only resident models, so Dream
// loads nothing then.
func (r *RadianceModels) Selectable(ctx context.Context, s *Service, kind string, provider provenance.Provider) ([]string, error) {
	if provider != provenance.ProviderRadiance {
		return s.ModelsFor(ctx, kind, provider), nil
	}
	if r.Listed == nil {
		var err error
		if r.Listed, err = s.Radiance.Catalogue(ctx, s.Store.Models, r.Account); err != nil {
			return nil, err
		}
		if r.Cards, err = modelrecords.Capabilities(ctx, s.Store, r.Listed); err != nil {
			return nil, err
		}
		if r.named, err = modelrecords.Names(ctx, s.Store); err != nil {
			return nil, err
		}
		if r.withheld, err = s.Store.Models.Withheld(ctx, "models"); err != nil {
			return nil, err
		}
	}
	use := map[string]*bool{}
	for _, m := range s.recorded(ctx) {
		use[m.ID] = m.On
	}
	var selected []string
	for _, model := range r.Listed {
		if r.OthersBusy && model.State != "resident" || !(kind == "video" && model.Capabilities.Video || kind == "image" && model.Capabilities.Image) {
			continue
		}
		on, recorded := use[model.ID]
		if on != nil && *on || on == nil && recorded && !model.Member && !r.withheld[model.ID] {
			selected = append(selected, model.ID)
		}
	}
	return selected, nil
}

// Slots is how many Dream cards may generate at once: one for each of Radiance's GPUs as its fleet
// reports them, or one while the fleet can't be read.
func (s *Service) Slots(ctx context.Context) int {
	if s.Radiance == nil {
		return 1
	}
	fleet, err := s.Radiance.FleetLoad(ctx)
	if err != nil {
		return 1
	}
	return max(1, len(fleet.Cards))
}

func (r *RadianceModels) Resident() map[string]bool {
	out := map[string]bool{}
	for _, model := range r.Listed {
		out[model.ID] = model.State == "resident"
	}
	return out
}

const NotFound = "Dream card or account not found"

var ErrConflict error = plugin.ConflictError("The Dream card or settings changed")
var ErrNameTaken error = plugin.ConflictError("Another project already has that name")
var ErrQuota = errors.New("Dream daily limit reached")

// Vision is the model Dream's checks read images with now, Administration › Models' Vision, or empty
// while none is chosen, when the checks wait.
func (s *Service) Vision() string { return s.StudioModels().Vision }

// Runs reports whether Dream makes the kind on the provider: in the cloud with a cloud model of the
// kind Library has it use; on Radiance with the kind's daily limit set, unless Library keeps every
// local model of the kind out of Dream.
func (s *Service) Runs(ctx context.Context, kind string, provider provenance.Provider) bool {
	allowed := s.ModelsFor(ctx, kind, provider)
	if provider == provenance.ProviderCloud {
		return len(allowed) > 0
	}
	limit := s.ImageLimit
	if kind == "video" {
		limit = s.VideoLimit
	}
	return limit > 0 && (len(allowed) > 0 || !slices.ContainsFunc(s.recorded(ctx), func(m models.DreamModel) bool { return s.ofKind(m, kind, provider) }))
}

// CloudAllowed reports whether an account's cards may run in the cloud.
func (s *Service) CloudAllowed(a accounts.Account) bool {
	return s.Enabled("cloud") && a.Access.Features["cloudModels"]
}

// ModelsFor are the kind's models Library lets Dream use on the provider (Use in Dream): the cloud's that
// say so, and every local one that doesn't say otherwise, which Radiance must also offer (selectable).
func (s *Service) ModelsFor(ctx context.Context, kind string, provider provenance.Provider) []string {
	var out []string
	for _, m := range s.recorded(ctx) {
		if s.ofKind(m, kind, provider) && (m.On != nil && *m.On || m.On == nil && provider == provenance.ProviderRadiance) {
			out = append(out, m.ID)
		}
	}
	return out
}

// ofKind reports whether a record's model makes the kind on the provider. A local record that names
// no kind may make either.
func (s *Service) ofKind(m models.DreamModel, kind string, provider provenance.Provider) bool {
	made := modelnames.HostedKind(m.ID)
	if made == "" && s.Cloud != nil && s.Cloud.Kind != nil {
		made = s.Cloud.Kind(m.ID)
	}
	if made != "" {
		return provider == provenance.ProviderCloud && made == kind
	}
	return provider == provenance.ProviderRadiance && (m.Kind == kind || m.Kind == "")
}

// recorded is Library's model records, none while they can't be read.
func (s *Service) recorded(ctx context.Context) []models.DreamModel {
	read := s.ReadModels
	if read == nil {
		read = s.Store.Models.DreamModels
	}
	models, err := read(ctx)
	if err != nil {
		slog.Warn("Dream could not read which models it may use", "error", err)
	}
	return models
}
