package generation

import (
	"cmp"
	"context"
	"fmt"
	"slices"

	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// pickClass is the model Studio chooses for a class of a kind while it can run, else
// Studio's pick among the class's, telling whether it switched from the one chosen.
func (s Service) pickClass(ctx context.Context, a accounts.Account, kind, speed string, defaults defaultModels) (string, bool, error) {
	output := kind
	if kind == "edit" {
		output = "image"
	}
	entries, err := s.catalogue(ctx, a, output)
	if err != nil {
		return "", false, err
	}
	chosen := defaults.ofSpeed(kind, speed)
	switched := false
	if chosen != "" {
		if s.Queue.ProviderOf(output, chosen) == provenance.ProviderCloud {
			if s.cloudAllowed(ctx, a, output, chosen) && (kind != "edit" || s.cardOf(entries, chosen).Edit) {
				return chosen, false, nil
			}
			switched = true
		} else if s.served(ctx, a, entries, output, []string{chosen}) != nil {
			switched = true
		} else if i := slices.IndexFunc(entries, func(e ModelEntry) bool { return e.ID == chosen }); kind != "edit" || i >= 0 && entries[i].Edits {
			return chosen, false, nil
		}
	}
	model, err := s.pickSpeed(ctx, entries, kind, speed)
	if err == nil && model == "" {
		err = Unavailable{Message: fmt.Sprintf("No %s %s model fits; name one from models", speed, output)}
	}
	return model, switched, err
}

// pickSpeed is Studio's own pick among entries of a kind (image, edit, video or animate) and class, as
// firstFit prefers, empty where there is none.
func (s Service) pickSpeed(ctx context.Context, entries []ModelEntry, kind, speed string) (string, error) {
	output, edit, animate := kind, kind == "edit", Role(kind) == RoleAnimate
	switch {
	case edit:
		output = "image"
	case animate:
		output = "video"
	}
	withheld, err := s.withheld(ctx)
	if err != nil {
		return "", err
	}
	ranks := []string{"fast", "turbo"}
	if speed == settings.SpeedQuality {
		ranks = []string{"quality", "standard"}
	}
	proven, err := s.proven(ctx, output)
	if err != nil {
		return "", err
	}
	model, _ := firstFit(ranked(entries, ranks, func(m ModelEntry) bool {
		return m.Capabilities.Kind == output && !withheld[m.ID] && (!edit || m.Edits) && (!animate || m.Capabilities.StartFrame)
	}), proven)
	return model, nil
}

// ranked are the entries that fit, in the order of their finer tiers.
func ranked(entries []ModelEntry, ranks []string, fits func(ModelEntry) bool) (out []ModelEntry) {
	for _, rank := range ranks {
		for _, m := range entries {
			if m.rank == rank && fits(m) {
				out = append(out, m)
			}
		}
	}
	return out
}

// cloudAllowed reports whether the account may run a cloud model of a kind here.
func (s Service) cloudAllowed(ctx context.Context, a accounts.Account, kind, model string) bool {
	allowed := a.Access.Features["cloudModels"] && s.Cloud != nil &&
		(kind == "chat" && s.Cloud.Converse != nil || kind != "chat" && s.Cloud.Generation != nil)
	if allowed && !a.Access.Features["uncensoredModels"] {
		if restricted, err := s.Store.Models.RestrictedModel(ctx, model); err != nil || restricted {
			return false
		}
	}
	return allowed
}

// presetRuns reports whether the account may write as a preset with its model, or its fallback, there.
func (s Service) presetRuns(ctx context.Context, a accounts.Account, id string) bool {
	p, err := s.Store.Settings.Preset(ctx, a, id)
	if err != nil {
		return false
	}
	return slices.ContainsFunc([]string{p.Model, p.FallbackModel}, func(model string) bool {
		if model == "" || modelnames.IsCloud(model) {
			return model != "" && s.cloudAllowed(ctx, a, "chat", model)
		}
		models, err := s.catalogue(ctx, a, "chat")
		return err == nil && s.served(ctx, a, models, "chat", []string{model}) == nil
	})
}

// pickFrom is the model of a kind the default given comes to: a model or preset, or none. One that
// can't run gives way to the best ready one: for text as choosing.Assistant.Text says, otherwise the
// fastest sensible one (fast, turbo, standard, then quality), one a job recently finished on before one
// none has, as a new model may not work yet, and a loaded one before the rest. It also tells whether it switched from a default Radiance no
// longer serves.
func (s Service) pickFrom(ctx context.Context, a accounts.Account, kind, chosen string) (string, bool, error) {
	if kind == "chat" {
		model, err := s.pickText(ctx, a, chosen)
		return model, false, err
	}
	edit := kind == "edit"
	if edit {
		kind = "image"
	}
	switchedCloud := false
	if chosen != "" && (modelnames.IsCloud(chosen) || s.Queue.ProviderOf(kind, chosen) == provenance.ProviderCloud) {
		if s.cloudAllowed(ctx, a, kind, chosen) {
			return chosen, false, nil
		}
		chosen, switchedCloud = "", true
	}
	models, err := s.catalogue(ctx, a, kind)
	if err != nil {
		return "", false, err
	}
	// A default Radiance no longer serves, such as a renamed model, gives way to the nearest it
	// does, as a failed job's switch would (queue.Nearest).
	if chosen != "" && s.served(ctx, a, models, kind, []string{chosen}) == nil {
		return chosen, false, nil
	}
	// Studio's own pick never lands on a model turned off or that no administrator has reviewed.
	withheld, err := s.withheld(ctx)
	if err != nil {
		return "", false, err
	}
	models = slices.DeleteFunc(models, func(m ModelEntry) bool { return withheld[m.ID] || edit && !m.Edits })
	if chosen != "" {
		for _, id := range s.Queue.Nearest(ctx, kind, chosen) {
			if slices.ContainsFunc(models, func(m ModelEntry) bool { return m.ID == id }) {
				return id, true, nil
			}
		}
	}
	fits := ranked(models, []string{"fast", "turbo", "standard", "quality"}, func(ModelEntry) bool { return true })
	proven, err := s.proven(ctx, kind)
	if err != nil {
		return "", false, err
	}
	if model, ok := firstFit(fits, proven); ok {
		return model, switchedCloud, nil
	}
	return "", false, Unavailable{Message: fmt.Sprintf("No %s model fits; name one from models", kind)}
}

// pickText is the text model the default given comes to (choosing.Assistant.Text).
func (s Service) pickText(ctx context.Context, a accounts.Account, chosen string) (string, error) {
	s = s.Once(ctx, a)
	model, err := cmp.Or(s.Assistant, &choosing.Assistant{}).Text(ctx, a, chosen, choosing.Offer{
		Cloud:  func(model string) bool { return s.cloudAllowed(ctx, a, "chat", model) },
		Preset: func(id string) bool { return s.presetRuns(ctx, a, id) },
		Served: func(model string) (bool, error) {
			models, err := s.catalogue(ctx, a, "chat")
			return err == nil && s.served(ctx, a, models, "chat", []string{model}) == nil, err
		},
		Ready: func() ([]radiance.Model, error) {
			models, err := s.catalogue(ctx, a, "chat")
			if err != nil {
				return nil, err
			}
			// Studio's own pick never lands on a model turned off or that no administrator has reviewed.
			withheld, err := s.withheld(ctx)
			if err != nil {
				return nil, err
			}
			listed := []radiance.Model{}
			for _, m := range models {
				// One that failed to load would fail again.
				if !withheld[m.ID] && m.state != "failed" {
					listed = append(listed, radiance.Model{ID: m.ID, State: m.state, Capabilities: radiance.Capabilities{Chat: true}})
				}
			}
			return listed, nil
		}})
	if err == nil && model == "" {
		err = Unavailable{Message: "No chat model fits; name one from models"}
	}
	return model, err
}

// firstFit is the first of models, in order, that a job recently finished on (proven), a loaded one
// first, else the first loaded one, else the first.
func firstFit(models []ModelEntry, proven map[string]bool) (string, bool) {
	for _, ok := range []func(m ModelEntry) bool{
		func(m ModelEntry) bool { return proven[m.ID] && m.state == "resident" },
		func(m ModelEntry) bool { return proven[m.ID] },
		func(m ModelEntry) bool { return m.state == "resident" },
		func(ModelEntry) bool { return true },
	} {
		if i := slices.IndexFunc(models, ok); i >= 0 {
			return models[i].ID, true
		}
	}
	return "", false
}

// MaskModel is the image model a masked edit of an item runs on: the account's edit model where it
// takes a mask, else the item's own, else the one Studio would pick among those that do.
func (s Service) MaskModel(ctx context.Context, a accounts.Account, item items.Media) (string, error) {
	s = s.Once(ctx, a)
	entries, err := s.catalogue(ctx, a, "image")
	if err != nil {
		return "", err
	}
	withheld, err := s.withheld(ctx)
	if err != nil {
		return "", err
	}
	entries = slices.DeleteFunc(entries, func(m ModelEntry) bool { return !m.Capabilities.Inpaint || withheld[m.ID] })
	edit, err := s.ResolveModel(ctx, a, RoleEdit, "")
	if err != nil {
		return "", err
	}
	for _, own := range []string{edit.Model, item.Model} {
		if own != "" && slices.ContainsFunc(entries, func(m ModelEntry) bool { return m.ID == own }) {
			return own, nil
		}
	}
	proven, err := s.proven(ctx, "image")
	if err != nil {
		return "", err
	}
	if model, ok := firstFit(entries, proven); ok {
		return model, nil
	}
	return "", Unavailable{Message: "No model here edits only part of an image"}
}
