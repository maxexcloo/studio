package config

import (
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Setting is one key of studio.yaml, defined by the field that holds it: its key from the yaml
// tag, its kind from the type, and doc, default, example and app from its tags. App settings
// (text, number, switch or list) may also be set in the app; a value in the file wins.
type Setting struct {
	Key         string `json:"key"`
	Kind        string `json:"kind"`
	Default     any    `json:"default,omitempty"`
	Description string `json:"description"`
	App         bool   `json:"-"`
	Example     string `json:"-"`
}

// PluginType describes a compiled-in plugin: its settings type (a struct pointer, or nil for none)
// and whether it runs unless configured otherwise, as plugins needing nothing outside Studio do.
type PluginType struct {
	Settings any
	On       bool
}

// Settings lists every key: Config's, then each plugin's Plugin fields and the fields of its
// settings type.
func Settings(plugins map[string]PluginType) []Setting {
	settings := leaves("", reflect.TypeFor[Config]())
	for _, id := range slices.Sorted(maps.Keys(plugins)) {
		prefix := "plugins." + id + "."
		for _, s := range leaves(prefix, reflect.TypeFor[Plugin]()) {
			if s.Key == prefix+"enabled" {
				s.Default = plugins[id].On
			}
			settings = append(settings, s)
		}
		if t := reflect.TypeOf(plugins[id].Settings); t != nil {
			settings = append(settings, leaves(prefix, t.Elem())...)
		}
	}
	return settings
}

// AppSettings are the settings administrators may also set in the app.
func AppSettings(settings []Setting) []Setting {
	return slices.DeleteFunc(slices.Clone(settings), func(s Setting) bool { return !s.App })
}

// field is a documented yaml field, skipping inline, ignored and plugin-map fields.
type field struct {
	reflect.StructField
	name string
}

func documented(t reflect.Type) []field {
	var out []field
	for f := range t.Fields() {
		name, _, _ := strings.Cut(f.Tag.Get("yaml"), ",")
		if name == "" || name == "-" || f.Type == reflect.TypeFor[map[string]Plugin]() {
			continue
		}
		if f.Tag.Get("doc") == "" {
			panic("config: " + t.Name() + "." + f.Name + " has no doc")
		}
		out = append(out, field{f, name})
	}
	return out
}

func block(t reflect.Type) (reflect.Type, bool) {
	if t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	return t, t.Kind() == reflect.Struct
}

func leaves(prefix string, t reflect.Type) []Setting {
	var out []Setting
	for _, f := range documented(t) {
		if inner, ok := block(f.Type); ok {
			out = append(out, leaves(prefix+f.name+".", inner)...)
			continue
		}
		s := Setting{Key: prefix + f.name, Kind: kind(f.Type), Description: f.Tag.Get("doc"),
			App: f.Tag.Get("app") == "true", Example: f.Tag.Get("example")}
		if s.App && !slices.Contains([]string{"text", "number", "switch", "list"}, s.Kind) {
			panic("config: " + s.Key + " is a " + s.Kind + ", which the app can't set")
		}
		if raw, ok := f.Tag.Lookup("default"); ok {
			s.Default = parse(s.Key, s.Kind, raw)
		} else if s.Example == "" && s.Kind != "records" {
			panic("config: " + s.Key + " has neither a default nor an example")
		}
		out = append(out, s)
	}
	return out
}

func kind(t reflect.Type) string {
	switch {
	case t == reflect.TypeFor[time.Duration]():
		return "duration"
	case t.Kind() == reflect.String:
		return "text"
	case t.Kind() == reflect.Int:
		return "number"
	case t.Kind() == reflect.Bool:
		return "switch"
	case t.Kind() == reflect.Slice && t.Elem().Kind() == reflect.String:
		return "list"
	case t.Kind() == reflect.Slice:
		return "records"
	case t.Kind() == reflect.Map:
		return "map"
	}
	panic("config: no kind for " + t.String())
}

// parse reads a default as the JSON value the app stores for its kind.
func parse(key, kind, raw string) any {
	switch kind {
	case "text":
		return raw
	case "number":
		if n, err := strconv.Atoi(raw); err == nil {
			return float64(n)
		}
	case "switch":
		if b, err := strconv.ParseBool(raw); err == nil {
			return b
		}
	}
	panic(fmt.Sprintf("config: %s's default %q isn't a %s", key, raw, kind))
}
