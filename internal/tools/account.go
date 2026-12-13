package tools

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"github.com/maxexcloo/studio/internal/plugin"
	"log/slog"
	"reflect"
	"strings"

	"github.com/maxexcloo/studio/internal/store"
)

func (s services) accountTools() map[string]plugin.Tool {
	return map[string]plugin.Tool{
		"preferences": {Title: "Preferences", Call: s.preferences, InputSchema: plugin.Schema("", ""),
			Description: "Read the user's Studio preferences, role and access."},
		"set_preferences": {Title: "Change Preferences", Mutates: true, Call: s.setPreferences, InputSchema: plugin.Schema(
			`"changes":{"type":"object","additionalProperties":false,"description":"Preferences to change.","properties":{"promptHistory":{"type":"boolean","description":"Keep submitted prompts in Recent."},"tileCaptions":{"type":"boolean","description":"Show captions on gallery tiles."}}}`, `"changes"`),
			Description: "Change the user's Studio preferences when the user asks."},
		"accounts": {Title: "Accounts", Admin: true, Mutates: true, Call: s.accounts, InputSchema: plugin.Schema(`
"action":{"enum":["list","save_group","set_default","set_user"],"description":"list reads users, groups and the default group; save_group creates or replaces a group; set_default names the group new accounts join; set_user moves an account to a group or changes its role."},
"group":{"type":"object","additionalProperties":false,"description":"save_group: the whole group; omit id to create one. A feature left out is off.","properties":{
"id":{"type":"string"},"name":{"type":"string"},"models":{"type":"array","items":{"type":"string"},"description":"Model IDs the group may use."},
"allModels":{"type":"boolean","description":"Every model, instead of models."},
"features":{"type":"object","propertyNames":{"enum":["characters","cloudModels","dream","loras","promptAssistant","uncensoredModels"]},"additionalProperties":{"type":"boolean"}}},"required":["name"]},
"group_id":{"type":"string","description":"set_default and set_user: the group."},
"account":{"type":"integer","description":"set_user: the account, from list."},
"role":{"enum":["administrator","user"],"description":"set_user: the account's role."}`, ""),
			Description: "Read users, groups, feature grants and the default group, or, only when asked, save a group, set the default group or move a user to a group or role. Never changes the caller's own account."},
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
	if reflect.ValueOf(args.Changes).IsZero() {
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

func (s services) accounts(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action  string       `json:"action"`
		Group   *store.Group `json:"group"`
		GroupID *string      `json:"group_id"`
		Account int64        `json:"account"`
		Role    *string      `json:"role"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	var account int64
	var group, event string
	switch args.Action {
	case "", "list":
		return s.Store.Admin(ctx, a.ID)
	case "save_group":
		if args.Group == nil || !args.Group.Valid() {
			return nil, plugin.ToolError{Message: "Give the group a name, valid model grants and known features"}
		}
		args.Group.Name = strings.TrimSpace(args.Group.Name)
		if args.Group.ID == "" {
			args.Group.ID = rand.Text()
		}
		if err := s.Store.SaveGroup(ctx, a.ID, *args.Group); err != nil {
			return nil, err
		}
		group, event = args.Group.ID, "group.changed"
	case "set_default":
		if args.GroupID == nil {
			return nil, invalid("set_default needs group_id")
		}
		if err := s.Store.SetDefaultGroup(ctx, a.ID, *args.GroupID); err != nil {
			return nil, err
		}
		group, event = *args.GroupID, "group.default"
	case "set_user":
		if args.Account <= 0 || args.GroupID == nil && args.Role == nil {
			return nil, invalid("set_user needs an account and group_id or role")
		}
		saved, err := s.Store.EditAdminAccount(ctx, a.ID, args.Account, store.AccountPatch{GroupID: args.GroupID, Role: args.Role})
		if errors.Is(err, store.ErrAccountConflict) || errors.Is(err, store.ErrInvalidAccount) {
			return nil, plugin.ToolError{Message: err.Error()}
		}
		if err != nil {
			return nil, err
		}
		account, event = saved.ID, "account.changed"
	default:
		return nil, invalid("choose list, save_group, set_default or set_user")
	}
	// Whoever the change reaches reads their access again, as after the same change in Settings.
	recipients, err := s.Store.AccessRecipients(ctx, account, group)
	if err != nil {
		slog.Error("find access event recipients", "error", err)
	}
	for _, id := range recipients {
		s.PublishCore(id, event, map[string]any{"accountId": account, "groupId": group})
	}
	return s.Store.Admin(ctx, a.ID)
}
