package tools

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"reflect"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// chatPreferences are the preferences Chat and MCP read and change: settings.Preferences' fields with
// a tool tag, by JSON name, each as its schema.
var chatPreferences = preferenceFields(reflect.TypeFor[settings.Preferences]())

func preferenceFields(t reflect.Type) map[string]map[string]any {
	out := map[string]map[string]any{}
	for i := range t.NumField() {
		f := t.Field(i)
		if f.Anonymous {
			maps.Copy(out, preferenceFields(f.Type))
			continue
		}
		about, ok := f.Tag.Lookup("tool")
		if !ok {
			continue
		}
		name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
		kind := f.Type
		if kind.Kind() == reflect.Pointer {
			kind = kind.Elem()
		}
		schema := map[string]any{"type": "string", "description": about}
		switch kind.Kind() {
		case reflect.Bool:
			schema["type"] = "boolean"
		case reflect.Int:
			schema["type"] = "integer"
		case reflect.Slice:
			items := "string"
			if kind.Elem().Kind() == reflect.Struct {
				items = "object"
			}
			schema["type"], schema["items"] = "array", map[string]string{"type": items}
		}
		out[name] = schema
	}
	return out
}

// chatPreferencesOf keeps the preferences Chat and MCP work with, leaving out what only the app
// keeps, such as drafts and what was last seen.
func (s services) chatPreferencesOf(prefs settings.Preferences) (map[string]json.RawMessage, error) {
	raw, err := json.Marshal(prefs)
	if err != nil {
		return nil, err
	}
	var all map[string]json.RawMessage
	if err := json.Unmarshal(raw, &all); err != nil {
		return nil, err
	}
	maps.DeleteFunc(all, func(name string, _ json.RawMessage) bool { return chatPreferences[name] == nil })
	return all, nil
}

func (s services) accountTools() map[string]plugin.Tool {
	properties, _ := json.Marshal(chatPreferences)
	out := map[string]plugin.Tool{
		"preferences": {Title: "Preferences", Call: s.preferences, InputSchema: plugin.Schema("", ""),
			Description: "Read the user's Studio preferences, role and access, and what they have made, as Settings › Stats shows it."},
		"set_preferences": {Title: "Change Preferences", Mutates: true, Call: s.setPreferences, InputSchema: plugin.Schema(
			`"changes":{"type":"object","additionalProperties":false,"description":"Preferences to change.","properties":`+string(properties)+`},
"reset":{"type":"boolean","description":"Reset preferences to Studio's defaults."}`, ""),
			Description: "Change or reset the user's Studio preferences when the user asks."},
	}
	if !s.SingleUser {
		var featureKeys []string
		for _, f := range accounts.Features {
			if f.Needs == "" || s.On(f.Needs) {
				featureKeys = append(featureKeys, f.Key)
			}
		}
		workFields := "imageModel, editModel, videoModel, textModel, upscaleEngine, preferUncensored for an account allowed uncensored models, imageCount, videoSeconds"
		out["accounts"] = plugin.Tool{Title: "Accounts", Admin: true, Mutates: true, Asks: AsksFor("save_group", "set_default", "set_user"), Call: s.accounts, InputSchema: plugin.Schema(`
"action":{`+plugin.Enum(accountActions...)+`,"description":"list reads users, groups and the default group; work reads an account's own default models and counts; save_group creates or replaces a group; set_default names the group new accounts join; set_user moves an account to a group, changes its role or disables it; set_work sets an account's own default models and counts."},
"group":{"type":"object","additionalProperties":false,"description":"save_group: the whole group; omit id to create one. A feature left out is off.","properties":{
"id":{"type":"string"},"name":{"type":"string"},"models":{"type":"array","items":{"type":"string"},"description":"Model IDs the group may use."},
"allModels":{"type":"boolean","description":"Every model, instead of models."},
"features":{"type":"object","propertyNames":{`+plugin.Enum(featureKeys...)+`},"additionalProperties":{"type":"boolean"}}},"required":["name"]},
"group_id":{"type":"string","description":"set_default and set_user: the group."},
"account":{"type":"integer","description":"work, set_user and set_work: the account, from list."},
"role":{"enum":["administrator","user"],"description":"set_user: the account's role."},
"disabled":{"type":"boolean","description":"set_user: true stops the account signing in."},
"work":{"type":"object","description":"set_work: the account's overrides by preferences' names (`+workFields+`); an empty value takes Studio's."}`, ""),
			Description: "Read users, groups, feature grants and the default group, or, only when asked, save a group, set the default group, move a user to a group or role, or disable a user. Never changes the caller's own account."}
		out["delete_account"] = plugin.Tool{Title: "Delete Account", Admin: true, Mutates: true, Destructive: true, MCPOnly: true, Call: s.deleteAccount, InputSchema: plugin.Schema(`
"account":{"type":"integer","description":"The user to remove and sign out, from accounts list. Everything of theirs is erased for good: gallery and files, prompts, chats, Taste, keys and settings."},
"gallery":{"type":"boolean","description":"With account: delete every item in their gallery and its files instead, keeping the account."},
"group_id":{"type":"string","description":"The group to remove. It must be empty and not the default."}`, ""),
			Description: "Delete one user, one user's gallery or one group. Only when the user asks. Never deletes the caller's own account."}
	}
	return out
}

func (s services) preferences(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	if err := plugin.Arguments(raw, &struct{}{}); err != nil {
		return nil, err
	}
	prefs, err := s.Store.Settings.Preferences(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	shown, err := s.chatPreferencesOf(prefs)
	if err != nil {
		return nil, err
	}
	stats, err := Read(ctx, Admin(s.Services).Stats, a, plugin.StatsQuery{})
	return map[string]any{"preferences": shown, "access": a.Access, "role": a.Role, "stats": stats}, err
}

func (s services) setPreferences(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Changes map[string]json.RawMessage `json:"changes"`
		Reset   bool                       `json:"reset"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if args.Reset {
		if len(args.Changes) > 0 {
			return nil, Invalid("give changes or reset, not both")
		}
		prefs, err := s.Store.Settings.ResetPreferences(ctx, a.ID)
		if err != nil {
			return nil, err
		}
		settings.PreferencesChanged.Publish(s.Publish, a.ID, prefs)
		shown, err := s.chatPreferencesOf(prefs)
		return map[string]any{"preferences": shown}, err
	}
	if len(args.Changes) == 0 {
		return nil, Invalid("name a preference to change")
	}
	for name := range args.Changes {
		if chatPreferences[name] == nil {
			return nil, Invalid("unknown preference " + name + "; change " + strings.Join(slices.Sorted(maps.Keys(chatPreferences)), ", "))
		}
	}
	changes, err := json.Marshal(args.Changes)
	if err != nil {
		return nil, err
	}
	var patch settings.Preferences
	if err := json.Unmarshal(changes, &patch); err != nil {
		return nil, Invalid(err.Error())
	}
	prefs, err := s.Store.Settings.PatchPreferences(ctx, a.ID, patch)
	if errors.Is(err, settings.ErrPreferences) {
		return nil, plugin.ToolError{Message: err.Error()}
	}
	if err != nil {
		return nil, err
	}
	settings.PreferencesChanged.Publish(s.Publish, a.ID, prefs)
	shown, err := s.chatPreferencesOf(prefs)
	return map[string]any{"preferences": shown}, err
}

type accountArgs struct {
	Action   string                  `json:"action"`
	Group    *accounts.Group         `json:"group"`
	GroupID  *string                 `json:"group_id"`
	Account  int64                   `json:"account"`
	Role     *string                 `json:"role"`
	Disabled *bool                   `json:"disabled"`
	Work     *settings.WorkOverrides `json:"work"`
}

var accountActions = []string{"list", "work", "save_group", "set_default", "set_user", "set_work"}

func (s services) accounts(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args accountArgs
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if args.Action == "delete_group" {
		return nil, plugin.Choose(accountActions)
	}
	return s.changeAccounts(ctx, a, args)
}

func (s services) deleteAccount(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Account int64   `json:"account"`
		GroupID *string `json:"group_id"`
		Gallery bool    `json:"gallery"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if (args.Account > 0) == (args.GroupID != nil) {
		return nil, Invalid("name one account or one group_id")
	}
	if args.Gallery {
		if args.Account == 0 {
			return nil, Invalid("name the account whose gallery to delete")
		}
		n, err := s.Media.DeleteGallery(ctx, a.ID, args.Account)
		return map[string]int64{"removed": n}, err
	}
	if args.GroupID != nil {
		return s.changeAccounts(ctx, a, accountArgs{Action: "delete_group", GroupID: args.GroupID})
	}
	if _, err := Admin(s.Services).DeleteAccount(ctx, a, plugin.AccountID{ID: args.Account}); err != nil {
		return nil, err
	}
	return s.Store.Accounts.Admin(ctx, a.ID)
}

func (s services) changeAccounts(ctx context.Context, a accounts.Account, args accountArgs) (any, error) {
	var account int64
	var group string
	var event events.Kind[accounts.AccessChange]
	switch args.Action {
	case "", "list":
		return s.Store.Accounts.Admin(ctx, a.ID)
	case "work":
		if args.Account <= 0 {
			return nil, Invalid("give work an account from list")
		}
		return Read(ctx, Admin(s.Services).AccountWork, a, plugin.AccountID{ID: args.Account})
	case "set_work":
		if args.Account <= 0 || args.Work == nil {
			return nil, Invalid("give set_work an account and work")
		}
		prefs, err := s.Store.Settings.PatchAccountWork(ctx, a.ID, args.Account, *args.Work)
		if errors.Is(err, settings.ErrPreferences) {
			return nil, plugin.ToolError{Message: err.Error()}
		}
		if err != nil {
			return nil, err
		}
		settings.PreferencesChanged.Publish(s.Publish, args.Account, prefs)
		return s.Store.Settings.AccountWork(ctx, a.ID, args.Account)
	case "save_group":
		if args.Group == nil || !args.Group.Valid() {
			return nil, plugin.ToolError{Message: "Give the group a name, valid model grants and known features"}
		}
		args.Group.Name = strings.TrimSpace(args.Group.Name)
		if args.Group.ID == "" {
			args.Group.ID = rand.Text()
		}
		if err := s.Store.Accounts.SaveGroup(ctx, a.ID, *args.Group); err != nil {
			return nil, err
		}
		group, event = args.Group.ID, accounts.GroupChanged
	case "set_default":
		if args.GroupID == nil {
			return nil, Invalid("give set_default a group_id")
		}
		if err := s.Store.Accounts.SetDefaultGroup(ctx, a.ID, *args.GroupID); err != nil {
			return nil, err
		}
		group, event = *args.GroupID, accounts.GroupDefault
	case "delete_group":
		err := s.Store.Accounts.DeleteGroup(ctx, a.ID, *args.GroupID)
		if errors.Is(err, accounts.ErrAccountConflict) {
			return nil, plugin.ToolError{Message: "Move the group's users and the default group elsewhere first"}
		}
		if err != nil {
			return nil, err
		}
		group, event = *args.GroupID, accounts.GroupChanged
	case "set_user":
		if args.Account <= 0 || args.GroupID == nil && args.Role == nil && args.Disabled == nil {
			return nil, Invalid("give set_user an account and a group_id, role or disabled")
		}
		saved, err := s.Store.Accounts.EditAdminAccount(ctx, a.ID, args.Account, accounts.AccountPatch{GroupID: args.GroupID, Role: args.Role, Disabled: args.Disabled})
		if errors.Is(err, accounts.ErrAccountConflict) || errors.Is(err, accounts.ErrInvalidAccount) {
			return nil, plugin.ToolError{Message: err.Error()}
		}
		if err != nil {
			return nil, err
		}
		account, event = saved.ID, accounts.AccountChanged
		// The change ends the account's sessions, so its open pages go too, as from Settings.
		defer s.Disconnect(saved.ID)
	default:
		return nil, plugin.Choose(accountActions)
	}
	// Whoever the change reaches reads their access again, as after the same change in Settings.
	recipients, err := s.Store.Accounts.AccessRecipients(ctx, account, group)
	if err != nil {
		slog.Error("find access event recipients", "error", err)
	}
	for _, id := range recipients {
		event.Publish(s.Publish, id, accounts.AccessChange{AccountID: account, GroupID: group})
	}
	return s.Store.Accounts.Admin(ctx, a.ID)
}
