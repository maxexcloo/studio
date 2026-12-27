package chat

import (
	"cmp"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"slices"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// presetsKey is the runtime setting holding the presets administrators offer to everyone.
const presetsKey = "chat-presets"

func (s *service) presets(ctx context.Context) ([]store.ChatPreset, int64, error) {
	presets := []store.ChatPreset{}
	version, err := s.Store.Setting(ctx, presetsKey, &presets)
	return presets, version, err
}

// sharedPresets are the presets offered to everyone that the account may use.
func (s *service) sharedPresets(ctx context.Context, a store.Account, _ plugin.None) ([]store.ChatPreset, error) {
	presets, _, err := s.presets(ctx)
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
	presets, version, err := s.presets(ctx)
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
		return nil, plugin.InputError("Give each preset its own name of up to 60 characters and a chat's settings, for up to 50 presets")
	}
	err = s.Store.SaveSetting(ctx, a.ID, presetsKey, presets, &version)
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
