package personal

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"reflect"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/tools"
)

type services struct{ plugin.Services }

// Tools are personal's tools, built on the services plugins get.
func Tools(on plugin.Services) map[string]plugin.Tool {
	s := services{on}
	properties, _ := json.Marshal(chatPreferences)
	return map[string]plugin.Tool{
		"preferences": {Title: "Preferences", Call: s.preferences, InputSchema: plugin.Schema("", ""),
			Description: "Read the user's Studio preferences, role and access, and what they have made, as Settings › Stats shows it."},
		"set_preferences": {Title: "Change Preferences", Mutates: true, Call: s.setPreferences, InputSchema: plugin.Schema(
			`"changes":{"type":"object","additionalProperties":false,"description":"Preferences to change.","properties":`+string(properties)+`},
"reset":{"type":"boolean","description":"Reset preferences to Studio's defaults."}`, ""),
			Description: "Change or reset the user's Studio preferences when the user asks."},
	}
}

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
	stats, err := tools.Read(ctx, tools.Admin(s.Services).Stats, a, plugin.StatsQuery{})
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
			return nil, tools.Invalid("give changes or reset, not both")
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
		return nil, tools.Invalid("name a preference to change")
	}
	for name := range args.Changes {
		if chatPreferences[name] == nil {
			return nil, tools.Invalid("unknown preference " + name + "; change " + strings.Join(slices.Sorted(maps.Keys(chatPreferences)), ", "))
		}
	}
	changes, err := json.Marshal(args.Changes)
	if err != nil {
		return nil, err
	}
	var patch settings.Preferences
	if err := json.Unmarshal(changes, &patch); err != nil {
		return nil, tools.Invalid(err.Error())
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
