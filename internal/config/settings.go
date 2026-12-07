package config

import (
	"maps"
	"reflect"
	"slices"
	"strconv"
	"strings"
)

// Setting is a studio.yaml setting administrators may also change in the app. A field tagged
// `app:"<description>"` defines one, its key from the yaml tag and its kind from its type, with an
// optional `default` tag; untagged fields stay file-only. A value in the file wins.
type Setting struct {
	Key         string `json:"key"`
	Kind        string `json:"kind"`
	Default     any    `json:"default,omitempty"`
	Description string `json:"description"`
}

// Settings lists Config's app settings, then each plugin's: its Plugin fields and the fields of
// its settings type (a struct pointer, or nil for none).
func Settings(plugins map[string]any) []Setting {
	settings := fields("", reflect.TypeFor[Config]())
	for _, id := range slices.Sorted(maps.Keys(plugins)) {
		prefix := "plugins." + id + "."
		settings = append(settings, fields(prefix, reflect.TypeFor[Plugin]())...)
		if t := reflect.TypeOf(plugins[id]); t != nil {
			settings = append(settings, fields(prefix, t.Elem())...)
		}
	}
	return settings
}

func fields(prefix string, t reflect.Type) []Setting {
	var out []Setting
	for field := range t.Fields() {
		name, _, _ := strings.Cut(field.Tag.Get("yaml"), ",")
		if name == "" || name == "-" {
			continue
		}
		ft := field.Type
		if ft.Kind() == reflect.Pointer {
			ft = ft.Elem()
		}
		if ft.Kind() == reflect.Struct {
			out = append(out, fields(prefix+name+".", ft)...)
			continue
		}
		description, ok := field.Tag.Lookup("app")
		if !ok {
			continue
		}
		s := Setting{Key: prefix + name, Description: description}
		switch {
		case ft.Kind() == reflect.String:
			s.Kind = "text"
		case ft.Kind() == reflect.Int:
			s.Kind = "number"
		case ft.Kind() == reflect.Bool:
			s.Kind = "switch"
		case ft.Kind() == reflect.Slice && ft.Elem().Kind() == reflect.String:
			s.Kind = "list"
		default:
			panic("config: no app setting kind for " + s.Key)
		}
		if raw, ok := field.Tag.Lookup("default"); ok {
			n, err := strconv.Atoi(raw)
			if err != nil || s.Kind != "number" {
				panic("config: only numbers take a default, " + s.Key)
			}
			s.Default = float64(n)
		}
		out = append(out, s)
	}
	return out
}
