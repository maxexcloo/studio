package plugin

import (
	"context"
	"encoding/json"

	"github.com/maxexcloo/studio/internal/store"
)

func (s Services) accountTools() map[string]Tool {
	return map[string]Tool{
		"preferences": {Title: "Preferences", Call: s.preferences, InputSchema: Schema("", ""),
			Description: "Read the user's Studio preferences, role and access."},
		"set_preferences": {Title: "Change Preferences", Mutates: true, Call: s.setPreferences, InputSchema: Schema(
			`"changes":{"type":"object","description":"Sections to merge in: appearance, keyboard, gallery, composer, promptHistory, dream or taste."}`, `"changes"`),
			Description: "Change the user's Studio preferences when the user asks."},
		"accounts": {Title: "Accounts", Admin: true, Call: s.accounts, InputSchema: Schema("", ""),
			Description: "Read users, groups, feature grants and the default access policy."},
	}
}

func (s Services) preferences(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	if err := Arguments(raw, &struct{}{}); err != nil {
		return nil, err
	}
	prefs, err := s.Store.Preferences(ctx, a.ID)
	return map[string]any{"preferences": prefs, "access": a.Access, "role": a.Role}, err
}

func (s Services) setPreferences(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Changes store.Preferences `json:"changes"`
	}
	if err := Arguments(raw, &args); err != nil {
		return nil, err
	}
	if len(args.Changes) == 0 || !args.Changes.Valid() {
		return nil, invalid("change only the known preference sections, each under 8 KiB")
	}
	prefs, err := s.Store.PatchPreferences(ctx, a.ID, args.Changes)
	if err == nil {
		s.PublishCore(a.ID, "preferences.changed", prefs)
	}
	return map[string]any{"preferences": prefs}, err
}

func (s Services) accounts(ctx context.Context, a store.Account, _ json.RawMessage) (any, error) {
	return s.Store.Admin(ctx, a.ID)
}
