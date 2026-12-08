package tools

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/maxexcloo/studio/internal/plugin"

	"github.com/maxexcloo/studio/internal/store"
)

func (s services) accountTools() map[string]plugin.Tool {
	return map[string]plugin.Tool{
		"preferences": {Title: "Preferences", Call: s.preferences, InputSchema: plugin.Schema("", ""),
			Description: "Read the user's Studio preferences, role and access."},
		"set_preferences": {Title: "Change Preferences", Mutates: true, Call: s.setPreferences, InputSchema: plugin.Schema(
			`"changes":{"type":"object","additionalProperties":false,"description":"Preferences to change.","properties":{"promptHistory":{"type":"boolean","description":"Keep submitted prompts in Recent."},"tileCaptions":{"type":"boolean","description":"Show captions on gallery tiles."}}}`, `"changes"`),
			Description: "Change the user's Studio preferences when the user asks."},
		"accounts": {Title: "Accounts", Admin: true, Call: s.accounts, InputSchema: plugin.Schema("", ""),
			Description: "Read users, groups, feature grants and the default access policy."},
	}
}

func (s services) preferences(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	if err := plugin.Arguments(raw, &struct{}{}); err != nil {
		return nil, err
	}
	prefs, err := s.Store.Preferences(ctx, a.ID)
	return map[string]any{"preferences": prefs, "access": a.Access, "role": a.Role}, err
}

func (s services) setPreferences(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Changes store.Preferences `json:"changes"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if args.Changes == (store.Preferences{}) {
		return nil, invalid("name a preference to change")
	}
	prefs, err := s.Store.PatchPreferences(ctx, a.ID, args.Changes)
	if errors.Is(err, store.ErrPreferences) {
		return nil, plugin.ToolError{Message: err.Error()}
	}
	if err != nil {
		return nil, err
	}
	s.PublishCore(a.ID, "preferences.changed", prefs)
	return map[string]any{"preferences": prefs}, nil
}

func (s services) accounts(ctx context.Context, a store.Account, _ json.RawMessage) (any, error) {
	return s.Store.Admin(ctx, a.ID)
}
