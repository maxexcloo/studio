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

	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/tools"
)

// Model is the chat model an ID names, or a preset's with the preset, where the account may use it. A
// preset whose own model is gone comes to its fallback.
func (s *Service) Model(ctx context.Context, a accounts.Account, id string) (choosing.Choice, error) {
	if id == "" {
		return choosing.Choice{}, ErrModel
	}
	if settings.IsPreset(id) {
		p, err := s.preset(ctx, a, id)
		if err != nil {
			return choosing.Choice{}, err
		}
		m, err := s.Model(ctx, a, p.Model)
		if errors.Is(err, ErrModel) && p.FallbackModel != "" {
			p = p.Backup()
			m, err = s.Model(ctx, a, p.Model)
		}
		m.Preset = p
		return m, err
	}
	if modelnames.IsCloud(id) {
		models, err := s.CloudModels(ctx, a)
		if err != nil {
			return choosing.Choice{}, err
		}
		m, err := ChatModel(models, id)
		return choosing.Choice{Model: m}, err
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return choosing.Choice{}, err
	}
	m, err := ChatModel(models, id)
	return choosing.Choice{Model: m}, err
}

func (s *Service) preset(ctx context.Context, a accounts.Account, id string) (*asking.Preset, error) {
	p, err := s.Store.Settings.Preset(ctx, a, id)
	if errors.Is(err, settings.ErrPreset) {
		err = ErrModel
	}
	return &asking.Preset{ID: id, ChatPreset: p}, err
}

// modelID is the model an ID names itself or as a preset, or "" for a preset the account can't use.
func (s *Service) modelID(ctx context.Context, a accounts.Account, id string) string {
	if !settings.IsPreset(id) {
		return id
	}
	p, err := s.preset(ctx, a, id)
	if err != nil {
		return ""
	}
	return p.Model
}

// CloudModels lists the Cloud plugin's chat models the account may use: none without cloud model
// access, and uncensored ones only with uncensored model access.
func (s *Service) CloudModels(ctx context.Context, a accounts.Account) ([]radiance.Model, error) {
	if s.Cloud.Models == nil || !a.Access.Features["cloudModels"] {
		return nil, nil
	}
	listed, err := s.Cloud.Models(ctx)
	if err != nil {
		return nil, err
	}
	var restricted *models.Restricted
	if !a.Access.Features["uncensoredModels"] {
		restricted, err = s.Store.Models.RestrictedModels(ctx)
		if err != nil {
			return nil, err
		}
	}
	return slices.DeleteFunc(slices.Clone(listed), func(m radiance.Model) bool {
		return restricted.Has(m.ID)
	}), nil
}

// Chat answers with a cloud model through the Cloud plugin's gateway, else with Radiance.
func (s *Service) Chat(ctx context.Context, model string, messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string)) (radiance.ChatMessage, error) {
	if settings.IsPreset(model) {
		return radiance.ChatMessage{}, ErrModel
	}
	if !modelnames.IsCloud(model) {
		return asking.Ask(ctx, s.Radiance, model, messages, tools, delta)
	}
	if s.Cloud.Converse == nil {
		return radiance.ChatMessage{}, ErrModel
	}
	return s.Cloud.Converse(ctx, model, messages, tools, delta)
}

func ChatModel(models []radiance.Model, id string) (radiance.Model, error) {
	for _, m := range models {
		if m.ID == id && m.Capabilities.Chat {
			return m, nil
		}
	}
	return radiance.Model{}, ErrModel
}

// Writer is the chat model, or the preset by its ID, a tool writes with: the one named, else the
// default text model.
func (s *Service) Writer(ctx context.Context, a accounts.Account, model string) (string, error) {
	return s.TextModel(ctx, a, model)
}

// TextModel is the chat model named, or the account's default one (tools.ResolveModel), which may be a
// preset's ID.
func (s *Service) TextModel(ctx context.Context, a accounts.Account, model string) (string, error) {
	r, err := tools.ResolveModel(ctx, s.Services, a, generation.RoleText, model)
	return r.Model, err
}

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

// ModelName names the Radiance model id as the picker does, or by its ID read as words when
// Radiance or the Library can't say.
func (s *Service) ModelName(ctx context.Context, id string) string {
	model := radiance.Model{ID: id}
	if raw, err := s.Radiance.Models(ctx); err == nil {
		var catalogue struct{ Data []radiance.Model }
		if json.Unmarshal(raw, &catalogue) == nil {
			if i := slices.IndexFunc(catalogue.Data, func(m radiance.Model) bool { return m.ID == id }); i >= 0 {
				model = catalogue.Data[i]
			}
		}
	}
	return radiance.NameOfCard(ctx, s.Store.Models, id, model)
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
	clouds, err := s.CloudModels(ctx, a)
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
	out.Default, _ = s.TextModel(ctx, a, "")
	out.Automatic, _ = tools.StudioText(ctx, s.Services, a)
	return out, nil
}

// unanswered reports whether Radiance couldn't be reached or didn't answer in time, rather than failed.
func unanswered(err error) bool {
	_, unreached := errors.AsType[*net.OpError](err)
	return unreached || errors.Is(err, context.DeadlineExceeded)
}
