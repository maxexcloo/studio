package chat

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/tools"
)

const errPresets = plugin.InputError("Give each preset its own name of up to 60 characters and a chat's settings, with a temperature of 0 to 2 and a top P above 0 to 1, for up to 50 presets")

// setUp sets a chat up as a preset does.
func setUp(ctx context.Context, tx *sql.Tx, conversation string, p store.ChatPreset) error {
	servers, err := json.Marshal(append([]string{}, p.Servers...))
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE chat_conversations SET model=?,thinking=?,instructions=?,variety=?,servers=?,temperature=?,top_p=?,fallback_model=? WHERE id=?`,
		p.Model, p.Thinking, strings.TrimSpace(p.Instructions), p.Variety, string(servers), p.Temperature, p.TopP, p.FallbackModel, conversation)
	return err
}

// sharedPresets are the presets offered to everyone that the account may use.
func (s *service) sharedPresets(ctx context.Context, a store.Account, _ plugin.None) ([]store.ChatPreset, error) {
	presets, _, err := s.Store.SharedPresets(ctx)
	return a.Shown(presets), err
}

// savedPreset is a route's preset, by the name it is saved under.
type savedPreset struct {
	Saved string `json:"-" query:"name"`
}

type presetForm struct {
	savedPreset
	store.ChatPreset
}

// savePreset saves a preset over the one it names, or else over any of its own name.
func (s *service) savePreset(ctx context.Context, a store.Account, in presetForm) ([]store.ChatPreset, error) {
	in.Saved = cmp.Or(in.Saved, in.Name)
	if in.Uncensored && !a.Access.Features["uncensoredModels"] {
		return nil, store.FeatureError("uncensoredModels")
	}
	return s.changePresets(ctx, a, func(presets []store.ChatPreset) ([]store.ChatPreset, error) {
		i := slices.IndexFunc(presets, store.ChatPreset{Name: in.Saved}.Named)
		if i < 0 {
			presets = append(presets, in.ChatPreset)
		} else {
			presets[i] = in.ChatPreset
		}
		return presets, nil
	}, in.Saved, in.Name)
}

func (s *service) deletePreset(ctx context.Context, a store.Account, in savedPreset) ([]store.ChatPreset, error) {
	return s.changePresets(ctx, a, func(presets []store.ChatPreset) ([]store.ChatPreset, error) {
		i := slices.IndexFunc(presets, store.ChatPreset{Name: in.Saved}.Named)
		if i < 0 {
			return nil, plugin.Refuse(http.StatusNotFound, "Preset not found")
		}
		return slices.Delete(presets, i, i+1), nil
	}, in.Saved)
}

// changePresets saves an administrator's change to the shared presets and tells every account. The
// change touches the presets named, which the administrator must be able to see.
func (s *service) changePresets(ctx context.Context, a store.Account, change func([]store.ChatPreset) ([]store.ChatPreset, error), names ...string) ([]store.ChatPreset, error) {
	if a.Role != store.Administrator {
		return nil, store.ErrForbidden
	}
	presets, version, err := s.Store.SharedPresets(ctx)
	if err != nil {
		return nil, err
	}
	for _, p := range presets {
		if len(a.Shown([]store.ChatPreset{p})) == 0 && slices.ContainsFunc(names, func(name string) bool { return p.Named(store.ChatPreset{Name: name}) }) {
			return nil, plugin.ConflictError(store.ErrPresetHidden.Error())
		}
	}
	if presets, err = change(presets); err != nil {
		return nil, err
	}
	if !store.PresetsValid(presets) {
		return nil, errPresets
	}
	err = s.Store.SaveSetting(ctx, a.ID, store.PresetsKey, presets, &version)
	if errors.Is(err, store.ErrStale) {
		return nil, plugin.ConflictError(err.Error())
	}
	if err != nil {
		return nil, err
	}
	accounts, err := s.Store.AccessRecipients(ctx, 0, "*")
	if err != nil {
		slog.Error("find preset event recipients", "error", err)
	}
	for _, id := range accounts {
		presetsChanged.Publish(s.Publish, id, struct{}{})
	}
	return a.Shown(presets), nil
}

// presetList is what chat_presets answers: the account's own presets and those offered to everyone.
type presetList struct {
	Own      []store.ChatPreset `json:"own"`
	Everyone []store.ChatPreset `json:"everyone"`
}

// listed is the presets with the ID that names each in place of a text model.
func (l presetList) listed() map[string][]store.OfferedPreset {
	of := func(presets []store.ChatPreset, everyone bool) []store.OfferedPreset {
		out := []store.OfferedPreset{}
		for _, p := range presets {
			out = append(out, store.OfferedPreset{ID: p.ID(everyone), Everyone: everyone, ChatPreset: p})
		}
		return out
	}
	return map[string][]store.OfferedPreset{"own": of(l.Own, false), "everyone": of(l.Everyone, true)}
}

// presetsTool lists chat presets, and saves or deletes the account's own or, for an administrator,
// one offered to everyone, as Settings and Administration do.
func (s *service) presetsTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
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
	named := store.ChatPreset{Name: args.Name}.Named
	if args.Action == "list" {
		for _, presets := range []*[]store.ChatPreset{&list.Own, &list.Everyone} {
			if args.Name != "" {
				*presets = slices.DeleteFunc(*presets, func(p store.ChatPreset) bool { return !named(p) })
				continue
			}
			for i := range *presets {
				(*presets)[i].Instructions = radiance.Truncate((*presets)[i].Instructions, 200)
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
			_, err = s.deletePreset(ctx, a, savedPreset{args.Name})
		} else {
			err = s.saveOwn(ctx, a, slices.Delete(saved, at, at+1))
		}
		return map[string]any{"deleted": args.Name}, err
	}
	preset := store.ChatPreset{Name: args.Name}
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
		case "temperature":
			preset.Temperature = nil
		case "top_p":
			preset.TopP = nil
		default:
			return nil, plugin.Choose(clearable)
		}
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
	set(&preset.Servers, args.Servers)
	set(&preset.Uncensored, args.Uncensored)
	if args.Everyone {
		_, err = s.savePreset(ctx, a, presetForm{savedPreset{args.Name}, preset})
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

func (s *service) presetLists(ctx context.Context, a store.Account) (presetList, error) {
	list := presetList{Own: []store.ChatPreset{}}
	prefs, err := s.Store.Preferences(ctx, a.ID)
	if err != nil {
		return list, err
	}
	if prefs.ChatPresets != nil {
		list.Own = *prefs.ChatPresets
	}
	list.Everyone, err = s.sharedPresets(ctx, a, plugin.None{})
	return list, err
}

// saveOwn saves the account's own presets as Settings does.
func (s *service) saveOwn(ctx context.Context, a store.Account, presets []store.ChatPreset) error {
	if !store.PresetsValid(presets) {
		return errPresets
	}
	patch := store.Preferences{ChatPresets: &presets}
	prefs, err := s.Store.PatchPreferences(ctx, a.ID, patch)
	if errors.Is(err, store.ErrPreferences) || errors.Is(err, store.ErrPresetHidden) {
		return plugin.ToolError{Message: err.Error()}
	}
	if err != nil {
		return err
	}
	store.PreferencesPatched.Publish(s.Publish, a.ID, prefs.Only(patch))
	return nil
}
