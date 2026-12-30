package settings

import (
	"context"
	"errors"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/store/accounts"
)

// PresetsKey is the runtime setting holding the presets administrators offer to everyone.
const PresetsKey = "chat-presets"

// A preset's ID names it wherever a text model is named: a text model setting, a writer or a chat's
// model. It says whose the preset is, as an account's own may share its name with one offered to
// everyone, and no model's ID starts as it does.
const (
	presetPrefix   = "preset:"
	everyonePreset = presetPrefix + "everyone:"
	ownPreset      = presetPrefix + "own:"
)

// ErrPreset is a preset that is gone or that the account may not use.
var ErrPreset = errors.New("Choose an available preset")

// IsPreset reports whether a text model choice names a preset rather than a model.
func IsPreset(id string) bool { return strings.HasPrefix(id, presetPrefix) }

// IsOwnPreset reports whether a choice names an account's own preset, which no Studio-wide setting may.
func IsOwnPreset(id string) bool { return strings.HasPrefix(id, ownPreset) }

// ID is what names the preset in place of a model.
func (p ChatPreset) ID(everyone bool) string {
	if everyone {
		return everyonePreset + p.Name
	}
	return ownPreset + p.Name
}

// OfferedPreset is a preset as an account may choose it.
type OfferedPreset struct {
	ID       string `json:"id"`
	Everyone bool   `json:"everyone,omitempty"`
	ChatPreset
}

// SharedPresets are the presets offered to everyone, and their version.
func (s *Store) SharedPresets(ctx context.Context) ([]ChatPreset, int64, error) {
	presets := []ChatPreset{}
	version, err := s.Setting(ctx, PresetsKey, &presets)
	return presets, version, err
}

// OfferedPresets are the account's own presets and those offered to everyone, whose place one of
// its own takes by having the same name.
func (s *Store) OfferedPresets(ctx context.Context, a accounts.Account) ([]OfferedPreset, error) {
	prefs, err := s.Preferences(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	shared, _, err := s.SharedPresets(ctx)
	if err != nil {
		return nil, err
	}
	out := []OfferedPreset{}
	own := deref(prefs.ChatPresets)
	for _, p := range ShownPresets(a, own) {
		out = append(out, OfferedPreset{ID: p.ID(false), ChatPreset: p})
	}
	for _, p := range ShownPresets(a, shared) {
		if !slices.ContainsFunc(own, p.Named) {
			out = append(out, OfferedPreset{ID: p.ID(true), Everyone: true, ChatPreset: p})
		}
	}
	return out, nil
}

// Preset is the preset an ID names, for the account to write with; ErrPreset where it is gone, or
// is uncensored or on an uncensored model the account may not use. A fallback it may not use is
// left out.
func (s *Store) Preset(ctx context.Context, a accounts.Account, id string) (ChatPreset, error) {
	var presets []ChatPreset
	name, own := strings.CutPrefix(id, ownPreset)
	if own {
		prefs, err := s.Preferences(ctx, a.ID)
		if err != nil {
			return ChatPreset{}, err
		}
		presets = deref(prefs.ChatPresets)
	} else {
		var everyones bool
		if name, everyones = strings.CutPrefix(id, everyonePreset); !everyones {
			return ChatPreset{}, ErrPreset
		}
		var err error
		if presets, _, err = s.SharedPresets(ctx); err != nil {
			return ChatPreset{}, err
		}
	}
	presets = ShownPresets(a, presets)
	i := slices.IndexFunc(presets, ChatPreset{Name: name}.Named)
	if i < 0 {
		return ChatPreset{}, ErrPreset
	}
	p := presets[i]
	if a.Access.Features["uncensoredModels"] {
		return p, nil
	}
	restricted, err := s.models.RestrictedModels(ctx)
	if err != nil {
		return ChatPreset{}, err
	}
	if restricted.Has(p.Model) {
		return ChatPreset{}, ErrPreset
	}
	if restricted.Has(p.FallbackModel) {
		p.FallbackModel = ""
	}
	return p, nil
}
