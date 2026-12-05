package plugin

import (
	"context"
	"encoding/json"

	"github.com/maxexcloo/studio/internal/store"
)

func (s Services) accountTools() map[string]Tool {
	return map[string]Tool{
		"preferences": {Title: "Preferences", Mutates: true, Call: s.preferences, InputSchema: schemaFor(
			`"changes":{"type":"object","description":"Sections to merge in (appearance, keyboard, gallery, composer, promptHistory, dream, taste); omit to read."}`, ""),
			Description: "Read the user's Studio preferences and access, or change them when the user asks."},
		"accounts": {Title: "Accounts", Admin: true, Call: s.accounts, InputSchema: schemaFor("", ""),
			Description: "Read users, groups, feature grants and the default access policy."},
	}
}

func (s Services) preferences(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Changes store.Preferences `json:"changes"`
	}
	if err := Arguments(raw, &args); err != nil {
		return nil, err
	}
	prefs, err := s.Store.Preferences(ctx, a.ID)
	if len(args.Changes) > 0 {
		if !args.Changes.Valid() {
			return nil, invalid("change only the known preference sections, each under 8 KiB")
		}
		prefs, err = s.Store.PatchPreferences(ctx, a.ID, args.Changes)
		if err == nil {
			s.PublishCore(a.ID, "preferences.changed", prefs)
		}
	}
	return map[string]any{"preferences": prefs, "access": a.Access, "role": a.Role}, err
}

func (s Services) accounts(ctx context.Context, a store.Account, _ json.RawMessage) (any, error) {
	return s.Store.Admin(ctx, a.ID)
}
