package tools

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"log/slog"
	"maps"
	"reflect"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/store"
)

// chatPreferences are the preferences Chat and MCP read and change: store.Preferences' fields with
// a tool tag, by JSON name, each as its schema.
var chatPreferences = preferenceFields(reflect.TypeFor[store.Preferences]())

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
// keeps, such as drafts and what was last seen, and chat-only ones when the chat plugin is off.
func (s services) chatPreferences() map[string]map[string]any {
	out := maps.Clone(chatPreferences)
	if !s.enabled("chat") {
		for _, name := range []string{"enhance", "enhanceAddOns", "reviewFirst", "textModel"} {
			delete(out, name)
		}
	}
	return out
}

func (s services) chatPreferencesOf(prefs store.Preferences) (map[string]json.RawMessage, error) {
	raw, err := json.Marshal(prefs)
	if err != nil {
		return nil, err
	}
	var all map[string]json.RawMessage
	if err := json.Unmarshal(raw, &all); err != nil {
		return nil, err
	}
	allowed := s.chatPreferences()
	maps.DeleteFunc(all, func(name string, _ json.RawMessage) bool { return allowed[name] == nil })
	return all, nil
}

func (s services) accountTools() map[string]plugin.Tool {
	properties, _ := json.Marshal(s.chatPreferences())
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
		for _, f := range store.Features {
			if f.Needs == "" || s.enabled(f.Needs) {
				featureKeys = append(featureKeys, f.Key)
			}
		}
		featuresEnum, _ := json.Marshal(featureKeys)
		workFields := "imageModel, videoModel, editModel, imageCount, videoSeconds"
		if s.enabled("chat") {
			workFields = "imageModel, videoModel, textModel, editModel, imageCount, videoSeconds"
		}
		out["accounts"] = plugin.Tool{Title: "Accounts", Admin: true, Mutates: true, Asks: asksFor("save_group", "set_default", "set_user"), Call: s.accounts, InputSchema: plugin.Schema(`
"action":{"enum":["list","work","save_group","set_default","set_user","set_work"],"description":"list reads users, groups and the default group; work reads an account's own default models and counts; save_group creates or replaces a group; set_default names the group new accounts join; set_user moves an account to a group, changes its role or disables it; set_work sets an account's own default models and counts."},
"group":{"type":"object","additionalProperties":false,"description":"save_group: the whole group; omit id to create one. A feature left out is off.","properties":{
"id":{"type":"string"},"name":{"type":"string"},"models":{"type":"array","items":{"type":"string"},"description":"Model IDs the group may use."},
"allModels":{"type":"boolean","description":"Every model, instead of models."},
"features":{"type":"object","propertyNames":{"enum":`+string(featuresEnum)+`},"additionalProperties":{"type":"boolean"}}},"required":["name"]},
"group_id":{"type":"string","description":"set_default and set_user: the group."},
"account":{"type":"integer","description":"work, set_user and set_work: the account, from list."},
"role":{"enum":["administrator","user"],"description":"set_user: the account's role."},
"disabled":{"type":"boolean","description":"set_user: true stops the account signing in."},
"work":{"type":"object","description":"set_work: the account's overrides by preferences' names (`+workFields+`); an empty value takes Studio's."}`, ""),
			Description: "Read users, groups, feature grants and the default group, or, only when asked, save a group, set the default group, move a user to a group or role, or disable a user. Never changes the caller's own account."}
		out["delete_account"] = plugin.Tool{Title: "Delete Account", Admin: true, Mutates: true, Destructive: true, MCPOnly: true, Call: s.deleteAccount, InputSchema: plugin.Schema(`
"account":{"type":"integer","description":"The user to remove and sign out, from accounts list. Their gallery is kept."},
"gallery":{"type":"boolean","description":"With account: delete every item in their gallery and its files instead, keeping the account."},
"group_id":{"type":"string","description":"The group to remove. It must be empty and not the default."}`, ""),
			Description: "Delete one user, one user's gallery or one group. Only when the user asks. Never deletes the caller's own account."}
	}
	return out
}

func (s services) preferences(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	if err := plugin.Arguments(raw, &struct{}{}); err != nil {
		return nil, err
	}
	prefs, err := s.Store.Preferences(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	shown, err := s.chatPreferencesOf(prefs)
	if err != nil {
		return nil, err
	}
	stats, err := read(ctx, s.admin().Stats, a, plugin.StatsQuery{})
	return map[string]any{"preferences": shown, "access": a.Access, "role": a.Role, "stats": stats}, err
}

func (s services) setPreferences(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Changes map[string]json.RawMessage `json:"changes"`
		Reset   bool                       `json:"reset"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if args.Reset {
		if len(args.Changes) > 0 {
			return nil, invalid("give changes or reset, not both")
		}
		prefs, err := s.Store.ResetPreferences(ctx, a.ID)
		if err != nil {
			return nil, err
		}
		store.PreferencesChanged.Publish(s.Publish, a.ID, prefs)
		shown, err := s.chatPreferencesOf(prefs)
		return map[string]any{"preferences": shown}, err
	}
	if len(args.Changes) == 0 {
		return nil, invalid("name a preference to change")
	}
	allowed := s.chatPreferences()
	for name := range args.Changes {
		if allowed[name] == nil {
			return nil, invalid("unknown preference " + name + "; change " + strings.Join(slices.Sorted(maps.Keys(allowed)), ", "))
		}
	}
	changes, err := json.Marshal(args.Changes)
	if err != nil {
		return nil, err
	}
	var patch store.Preferences
	if err := json.Unmarshal(changes, &patch); err != nil {
		return nil, invalid(err.Error())
	}
	prefs, err := s.Store.PatchPreferences(ctx, a.ID, patch)
	if errors.Is(err, store.ErrPreferences) {
		return nil, plugin.ToolError{Message: err.Error()}
	}
	if err != nil {
		return nil, err
	}
	store.PreferencesChanged.Publish(s.Publish, a.ID, prefs)
	shown, err := s.chatPreferencesOf(prefs)
	return map[string]any{"preferences": shown}, err
}

type accountArgs struct {
	Action   string               `json:"action"`
	Group    *store.Group         `json:"group"`
	GroupID  *string              `json:"group_id"`
	Account  int64                `json:"account"`
	Role     *string              `json:"role"`
	Disabled *bool                `json:"disabled"`
	Work     *store.WorkOverrides `json:"work"`
}

var accountActions = []string{"list", "work", "save_group", "set_default", "set_user", "set_work"}

func (s services) accounts(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args accountArgs
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if args.Action == "delete_group" || args.Action == "delete_user" {
		return nil, plugin.Choose(accountActions)
	}
	return s.changeAccounts(ctx, a, args)
}

func (s services) deleteAccount(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Account int64   `json:"account"`
		GroupID *string `json:"group_id"`
		Gallery bool    `json:"gallery"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if (args.Account > 0) == (args.GroupID != nil) {
		return nil, invalid("name one account or one group_id")
	}
	if args.Gallery {
		if args.Account == 0 {
			return nil, invalid("name the account whose gallery to delete")
		}
		n, err := s.Media.DeleteGallery(ctx, a.ID, args.Account)
		return map[string]int64{"removed": n}, err
	}
	if args.GroupID != nil {
		return s.changeAccounts(ctx, a, accountArgs{Action: "delete_group", GroupID: args.GroupID})
	}
	return s.changeAccounts(ctx, a, accountArgs{Action: "delete_user", Account: args.Account})
}

func (s services) changeAccounts(ctx context.Context, a store.Account, args accountArgs) (any, error) {
	var account int64
	var group string
	var event events.Kind[store.AccessChange]
	switch args.Action {
	case "", "list":
		return s.Store.Admin(ctx, a.ID)
	case "work":
		if args.Account <= 0 {
			return nil, invalid("give work an account from list")
		}
		return read(ctx, s.admin().AccountWork, a, plugin.AccountID{ID: args.Account})
	case "set_work":
		if args.Account <= 0 || args.Work == nil {
			return nil, invalid("give set_work an account and work")
		}
		prefs, err := s.Store.PatchAccountWork(ctx, a.ID, args.Account, *args.Work)
		if errors.Is(err, store.ErrPreferences) {
			return nil, plugin.ToolError{Message: err.Error()}
		}
		if err != nil {
			return nil, err
		}
		store.PreferencesChanged.Publish(s.Publish, args.Account, prefs)
		return prefs.WorkOverrides, nil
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
		group, event = args.Group.ID, store.GroupChanged
	case "set_default":
		if args.GroupID == nil {
			return nil, invalid("give set_default a group_id")
		}
		if err := s.Store.SetDefaultGroup(ctx, a.ID, *args.GroupID); err != nil {
			return nil, err
		}
		group, event = *args.GroupID, store.GroupDefault
	case "delete_group":
		err := s.Store.DeleteGroup(ctx, a.ID, *args.GroupID)
		if errors.Is(err, store.ErrAccountConflict) {
			return nil, plugin.ToolError{Message: "Move the group's users and the default group elsewhere first"}
		}
		if err != nil {
			return nil, err
		}
		group, event = *args.GroupID, store.GroupChanged
	case "set_user", "delete_user":
		remove := args.Action == "delete_user"
		if args.Account <= 0 || !remove && args.GroupID == nil && args.Role == nil && args.Disabled == nil {
			return nil, invalid("give set_user an account and a group_id, role or disabled")
		}
		var saved store.AdminAccount
		var err error
		if remove {
			saved, err = s.Store.SaveAdminAccount(ctx, a.ID, store.AdminAccount{ID: args.Account}, true)
		} else {
			saved, err = s.Store.EditAdminAccount(ctx, a.ID, args.Account, store.AccountPatch{GroupID: args.GroupID, Role: args.Role, Disabled: args.Disabled})
		}
		if errors.Is(err, store.ErrAccountConflict) || errors.Is(err, store.ErrInvalidAccount) {
			return nil, plugin.ToolError{Message: err.Error()}
		}
		if err != nil {
			return nil, err
		}
		account, event = saved.ID, store.AccountChanged
		// The change ends the account's sessions, so its open pages go too, as from Settings.
		defer s.Disconnect(saved.ID, remove)
	default:
		return nil, plugin.Choose(accountActions)
	}
	// Whoever the change reaches reads their access again, as after the same change in Settings.
	recipients, err := s.Store.AccessRecipients(ctx, account, group)
	if err != nil {
		slog.Error("find access event recipients", "error", err)
	}
	for _, id := range recipients {
		event.Publish(s.Publish, id, store.AccessChange{AccountID: account, GroupID: group})
	}
	return s.Store.Admin(ctx, a.ID)
}
