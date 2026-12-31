package assistant

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"net"
	"slices"

	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func (s *Service) ModelCard(ctx context.Context, a accounts.Account, model string) capability.Set {
	if model == "" || s.Radiance == nil {
		return capability.Set{}
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return capability.Set{}
	}
	card, err := s.Generation(ctx, models, model)
	if err != nil {
		return capability.Set{}
	}
	return card
}

// listedPreset is what a preset's entry in the text models says beside its model's.
type listedPreset struct {
	Model    string `json:"model"`
	Name     string `json:"name"`
	Everyone bool   `json:"everyone"`
}

// withPresets adds the account's presets to its text models, each as its own model's entry; one whose
// model isn't listed is left out.
func (s *Service) withPresets(ctx context.Context, a accounts.Account, list []any) ([]any, error) {
	presets, err := s.Store.Settings.OfferedPresets(ctx, a)
	if err != nil {
		return nil, err
	}
	entries := map[string]map[string]any{}
	for _, entry := range list {
		card := entry.(map[string]any)
		id, _ := card["id"].(string)
		entries[id] = card
	}
	for _, p := range presets {
		card, ok := entries[p.Model]
		if !ok || card["member"] == true {
			continue
		}
		card = maps.Clone(card)
		name, _ := card["name"].(string)
		card["id"], card["name"], card["preset"] = p.ID, p.Name, listedPreset{p.Model, name, p.Everyone}
		list = append(list, card)
	}
	return list, nil
}

type textModels struct {
	// Automatic is Default with no text model chosen, for Settings › Models to name.
	Automatic string `json:"automatic"`
	// Data are Radiance's cards as they stand, with Studio's additions, and cloud models alike, then
	// the presets the account may choose, each as its model's entry under the preset's ID and name.
	Data []any `json:"data"`
	// Default is the text model a writer or a new chat uses when nobody chose one; empty when none fits.
	Default string `json:"default"`
	// Unavailable says Radiance isn't answering, so Data holds cloud models alone: a model missing from
	// it may only be out of reach.
	Unavailable bool `json:"unavailable"`
	// Vision says Inspect Image has a model to read images with.
	Vision bool `json:"vision"`
}

// ServeModels lists the text models. While Radiance isn't answering it lists the account's cloud
// models, and fails as Radiance did where there are none.
func (s *Service) ServeModels(ctx context.Context, a accounts.Account, _ plugin.None) (textModels, error) {
	models, down := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if down != nil && !unanswered(down) {
		return textModels{}, plugin.UpstreamError(down)
	}
	clouds, err := s.Texts().CloudModels(ctx, a)
	if err != nil {
		// Radiance's models still chat while the gateway is out.
		slog.Warn("Studio could not list the cloud chat models", "error", err)
	}
	if down != nil {
		if len(clouds) == 0 {
			return textModels{}, plugin.UpstreamError(down)
		}
		slog.Warn("Radiance isn't answering, so only cloud chat models are listed", "error", down)
	}
	names, err := modelrecords.Names(ctx, s.Store)
	if err != nil {
		return textModels{}, err
	}
	unreviewed, err := s.Store.Models.Unreviewed(ctx, "models")
	if err != nil {
		return textModels{}, err
	}
	disabled, err := s.Store.Models.Disabled(ctx, "models")
	if err != nil {
		return textModels{}, err
	}
	// A pool's member is the pool to a person: it takes the pool's name, and the picker leaves it out.
	poolOf := map[string]radiance.Model{}
	for _, m := range models {
		for _, member := range m.Pool {
			poolOf[member] = m
		}
	}
	list := []any{}
	for _, m := range models {
		if !m.Capabilities.Chat {
			continue
		}
		card := map[string]any{}
		if err := json.Unmarshal(m.Card, &card); err != nil {
			return textModels{}, err
		}
		named := m
		if pool, ok := poolOf[m.ID]; ok {
			named = pool
		}
		card["name"] = modelrecords.Name(named, names[named.ID])
		card["member"], card["thinking"], card["thinkingInstead"] = m.Member, asking.ThinkingLevels(m), asking.Instead(s.Radiance, m.ID)
		// Pickers leave out a model turned off or no administrator has reviewed unless it is the one chosen.
		card["unreviewed"], card["disabled"] = unreviewed[m.ID], disabled[m.ID]
		list = append(list, card)
	}
	slices.SortStableFunc(list, func(a, b any) int {
		return cmp.Compare(a.(map[string]any)["name"].(string), b.(map[string]any)["name"].(string))
	})
	instead := s.Cloud.Instead
	if instead == nil {
		instead = func(string) map[string]string { return nil }
	}
	for _, m := range clouds {
		list = append(list, map[string]any{"id": m.ID, "name": modelnames.FromCloudID(m.ID), "cloud": true, "thinking": asking.ThinkingLevels(m), "thinkingInstead": instead(m.ID), "unreviewed": unreviewed[m.ID], "disabled": disabled[m.ID],
			"max_model_len": m.MaxModelLen, "capabilities": map[string]bool{"documents": m.Capabilities.Documents, "image": m.Capabilities.ImageInput,
				"reasoning": m.Capabilities.Reasoning}})
	}
	if list, err = s.withPresets(ctx, a, list); err != nil {
		return textModels{}, err
	}
	ctx = choosing.WithAccount(ctx, a)
	out := textModels{Data: list, Unavailable: down != nil, Vision: a.Access.Features["promptAssistant"] && s.Assistant.ReadsImages(ctx, models)}
	out.Default, _ = s.Texts().TextModel(ctx, a, "")
	out.Automatic, _ = s.Texts().Default(ctx, a, false)
	return out, nil
}

// unanswered reports whether Radiance couldn't be reached or didn't answer in time, rather than failed.
func unanswered(err error) bool {
	_, unreached := errors.AsType[*net.OpError](err)
	return unreached || errors.Is(err, context.DeadlineExceeded)
}
