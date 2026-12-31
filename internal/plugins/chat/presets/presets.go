package presets

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"slices"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/tools"
	"github.com/maxexcloo/studio/internal/wording"
)

var presetsChanged = events.Of[struct{}]("chat.presets.changed")

const errPresets = plugin.InputError("Give each preset its own name of up to 60 characters and a chat's settings, with a temperature of 0 to 2 and a top P above 0 to 1, for up to 50 presets")

// Shared are the presets offered to everyone that the account may use.
func (s *Service) Shared(ctx context.Context, a accounts.Account, _ plugin.None) ([]settings.ChatPreset, error) {
	presets, _, err := s.Store.Settings.SharedPresets(ctx)
	return settings.ShownPresets(a, presets), err
}

// Save saves a preset over the one it names, or else over any of its own name.
func (s *Service) Save(ctx context.Context, a accounts.Account, in wire.PresetForm) ([]settings.ChatPreset, error) {
	in.Saved = cmp.Or(in.Saved, in.Name)
	if in.Uncensored && !a.Access.Features["uncensoredModels"] {
		return nil, accounts.FeatureError("uncensoredModels")
	}
	return s.changePresets(ctx, a, func(presets []settings.ChatPreset) ([]settings.ChatPreset, error) {
		i := slices.IndexFunc(presets, settings.ChatPreset{Name: in.Saved}.Named)
		if i < 0 {
			presets = append(presets, in.ChatPreset)
		} else {
			presets[i] = in.ChatPreset
		}
		return presets, nil
	}, in.Saved, in.Name)
}

func (s *Service) Delete(ctx context.Context, a accounts.Account, in wire.SavedPreset) ([]settings.ChatPreset, error) {
	return s.changePresets(ctx, a, func(presets []settings.ChatPreset) ([]settings.ChatPreset, error) {
		i := slices.IndexFunc(presets, settings.ChatPreset{Name: in.Saved}.Named)
		if i < 0 {
			return nil, plugin.Refuse(http.StatusNotFound, "Preset not found")
		}
		return slices.Delete(presets, i, i+1), nil
	}, in.Saved)
}

// changePresets saves an administrator's change to the shared presets and tells every account. The
// change touches the presets named, which the administrator must be able to see.
func (s *Service) changePresets(ctx context.Context, a accounts.Account, change func([]settings.ChatPreset) ([]settings.ChatPreset, error), names ...string) ([]settings.ChatPreset, error) {
	if a.Role != accounts.Administrator {
		return nil, accounts.ErrForbidden
	}
	presets, version, err := s.Store.Settings.SharedPresets(ctx)
	if err != nil {
		return nil, err
	}
	for _, p := range presets {
		if len(settings.ShownPresets(a, []settings.ChatPreset{p})) == 0 && slices.ContainsFunc(names, func(name string) bool { return p.Named(settings.ChatPreset{Name: name}) }) {
			return nil, plugin.ConflictError(settings.ErrPresetHidden.Error())
		}
	}
	if presets, err = change(presets); err != nil {
		return nil, err
	}
	if !settings.PresetsValid(presets) {
		return nil, errPresets
	}
	err = s.Store.Settings.SaveSetting(ctx, a.ID, settings.PresetsKey, presets, &version)
	if errors.Is(err, settings.ErrStale) {
		return nil, plugin.ConflictError(err.Error())
	}
	if err != nil {
		return nil, err
	}
	accounts, err := s.Store.Accounts.AccessRecipients(ctx, 0, "*")
	if err != nil {
		slog.Error("find preset event recipients", "error", err)
	}
	for _, id := range accounts {
		presetsChanged.Publish(s.Publish, id, struct{}{})
	}
	return settings.ShownPresets(a, presets), nil
}

// presetList is what chat_presets answers: the account's own presets and those offered to everyone.
type presetList struct {
	Own      []settings.ChatPreset `json:"own"`
	Everyone []settings.ChatPreset `json:"everyone"`
}

// listed is the presets with the ID that names each in place of a text model.
func (l presetList) listed() map[string][]settings.OfferedPreset {
	of := func(presets []settings.ChatPreset, everyone bool) []settings.OfferedPreset {
		out := []settings.OfferedPreset{}
		for _, p := range presets {
			out = append(out, settings.OfferedPreset{ID: p.ID(everyone), Everyone: everyone, ChatPreset: p})
		}
		return out
	}
	return map[string][]settings.OfferedPreset{"own": of(l.Own, false), "everyone": of(l.Everyone, true)}
}

// call lists chat presets, and saves or deletes the account's own or, for an administrator,
// one offered to everyone, as Settings and Administration do.
func (s *Service) call(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action       string    `json:"action"`
		Name         string    `json:"name"`
		Rename       string    `json:"rename"`
		Everyone     bool      `json:"everyone"`
		Model        string    `json:"model"`
		Fallback     *string   `json:"fallback_model"`
		Thinking     *string   `json:"thinking"`
		Instructions *string   `json:"instructions"`
		Variety      *string   `json:"variety"`
		Enhance      *string   `json:"enhance"`
		AddOns       *[]string `json:"enhance_add_ons"`
		Temperature  *float64  `json:"temperature"`
		TopP         *float64  `json:"top_p"`
		Clear        []string  `json:"clear"`
		Servers      *[]string `json:"servers"`
		Uncensored   *bool     `json:"uncensored"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if !slices.Contains(presetActions, args.Action) {
		return nil, plugin.Choose(presetActions)
	}
	list, err := s.presetLists(ctx, a)
	if err != nil {
		return nil, err
	}
	named := settings.ChatPreset{Name: args.Name}.Named
	if args.Action == "list" {
		for _, presets := range []*[]settings.ChatPreset{&list.Own, &list.Everyone} {
			if args.Name != "" {
				*presets = slices.DeleteFunc(*presets, func(p settings.ChatPreset) bool { return !named(p) })
				continue
			}
			for i := range *presets {
				(*presets)[i].Instructions = wording.Truncate((*presets)[i].Instructions, 200)
			}
		}
		return list.listed(), nil
	}
	if args.Name == "" {
		return nil, plugin.ToolError{Message: "Name the preset"}
	}
	saved := list.Own
	if args.Everyone {
		saved = list.Everyone
	}
	at := slices.IndexFunc(saved, named)
	if args.Action == "delete" {
		if at < 0 {
			return nil, plugin.Refuse(http.StatusNotFound, "Preset not found")
		}
		if args.Everyone {
			_, err = s.Delete(ctx, a, wire.SavedPreset{Saved: args.Name})
		} else {
			err = s.saveOwn(ctx, a, slices.Delete(saved, at, at+1))
		}
		return map[string]any{"deleted": args.Name}, err
	}
	preset := settings.ChatPreset{Name: args.Name}
	if at >= 0 {
		preset = saved[at]
	}
	preset.Name = cmp.Or(args.Rename, preset.Name)
	if args.Model != "" {
		if preset.Model, err = tools.Model(ctx, s.Services, a, "chat", args.Model); err != nil {
			return nil, err
		}
	}
	if preset.Model == "" {
		return nil, plugin.ToolError{Message: "Give a new preset a chat model"}
	}
	if args.Fallback != nil {
		if preset.FallbackModel, err = tools.Model(ctx, s.Services, a, "chat", *args.Fallback); err != nil {
			return nil, err
		}
	}
	for _, field := range args.Clear {
		switch field {
		case "enhance_add_ons":
			preset.EnhanceAddOns = nil
		case "temperature":
			preset.Temperature = nil
		case "top_p":
			preset.TopP = nil
		default:
			return nil, plugin.Choose(clearable)
		}
	}
	if args.AddOns != nil {
		preset.EnhanceAddOns = args.AddOns
	}
	if args.Temperature != nil {
		preset.Temperature = args.Temperature
	}
	if args.TopP != nil {
		preset.TopP = args.TopP
	}
	set(&preset.Thinking, args.Thinking)
	set(&preset.Instructions, args.Instructions)
	set(&preset.Variety, args.Variety)
	set(&preset.Enhance, args.Enhance)
	if preset.Enhance == settings.EnhanceOff {
		preset.Enhance = ""
	}
	set(&preset.Servers, args.Servers)
	set(&preset.Uncensored, args.Uncensored)
	if args.Everyone {
		_, err = s.Save(ctx, a, wire.PresetForm{SavedPreset: wire.SavedPreset{Saved: args.Name}, ChatPreset: preset})
		return preset, err
	}
	if at >= 0 {
		saved[at] = preset
	} else {
		saved = append(saved, preset)
	}
	return preset, s.saveOwn(ctx, a, saved)
}

func set[T any](field, value *T) {
	if value != nil {
		*field = *value
	}
}

func (s *Service) presetLists(ctx context.Context, a accounts.Account) (presetList, error) {
	list := presetList{Own: []settings.ChatPreset{}}
	prefs, err := s.Store.Settings.Preferences(ctx, a.ID)
	if err != nil {
		return list, err
	}
	if prefs.ChatPresets != nil {
		list.Own = *prefs.ChatPresets
	}
	list.Everyone, err = s.Shared(ctx, a, plugin.None{})
	return list, err
}

// saveOwn saves the account's own presets as Settings does.
func (s *Service) saveOwn(ctx context.Context, a accounts.Account, presets []settings.ChatPreset) error {
	if !settings.PresetsValid(presets) {
		return errPresets
	}
	patch := settings.Preferences{ChatPresets: &presets}
	prefs, err := s.Store.Settings.PatchPreferences(ctx, a.ID, patch)
	if errors.Is(err, settings.ErrPreferences) || errors.Is(err, settings.ErrPresetHidden) {
		return plugin.ToolError{Message: err.Error()}
	}
	if err != nil {
		return err
	}
	settings.PreferencesPatched.Publish(s.Publish, a.ID, prefs.Only(patch))
	return nil
}
