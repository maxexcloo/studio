package config

import (
	"cmp"
	"fmt"
	"maps"
	"os"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Setting is one key of studio.yaml, defined by the field that holds it: its key from the yaml
// tag, its kind from the type, and doc, default, example, app, live, options, needs, required, min and max from its tags.
// hint:"-" keeps the doc out of the app, for a setting whose label already says it.
// App settings (text, number, switch or list) may also be set in the app; a value in the file wins.
type Setting struct {
	Key         string `json:"key"`
	Kind        string `json:"kind"`
	Default     any    `json:"default,omitempty"`
	Description string `json:"description"`
	// Options names where a text or list setting's choices come from, for the app to offer:
	// hours (a daily span), timezone (IANA zones), values:<a>,<b>… (a fixed set) or models:<kind>, where kind is chat,
	// vision, embedding, mask, image or video, cloud:<kind> takes only cloud models and <kind>+cloud takes both.
	Options string `json:"options,omitempty"`
	// Needs names the plugin a setting means nothing without; the app hides it while that plugin is off.
	Needs string `json:"needs,omitempty"`
	// Requires names the plugins a plugin's switch needs on first.
	Requires []string `json:"requires,omitempty"`
	// Required marks the settings a plugin can't start without one of; the app offers them beside
	// the plugin's switch while it is off.
	Required bool `json:"required,omitempty"`
	// Min and Max bound a number.
	Min *int `json:"min,omitempty"`
	Max *int `json:"max,omitempty"`
	App bool `json:"-"`
	// Saved marks a setting only studio.yaml and the environment set, which the app once did too: what it
	// saved applies until one of them sets it.
	Saved   bool   `json:"-"`
	Example string `json:"-"`
	// Live marks an app setting Studio applies as soon as it is saved, without restarting.
	Live bool `json:"-"`
	// Unset is what stands in while the setting has no value: the keys of the settings it takes
	// after, the first that comes to something winning, else the words that say it.
	Unset string `json:"-"`
}

// PluginType describes a compiled-in plugin: its settings type (a struct pointer, or nil for none)
// and whether it runs unless configured otherwise, as plugins needing nothing outside Studio do.
type PluginType struct {
	Settings any
	On       bool
	// Description says what the plugin does, as its enabled setting's.
	Description string
	// Needs names the plugins that must also be on; with one off, this one's default is off too.
	Needs []string
}

// Settings lists every key: Config's, then each plugin's Plugin fields and the fields of its
// settings type.
func Settings(plugins map[string]PluginType) []Setting {
	settings := leaves("", reflect.TypeFor[Config]())
	for _, id := range slices.Sorted(maps.Keys(plugins)) {
		prefix := "plugins." + id + "."
		for _, s := range leaves(prefix, reflect.TypeFor[Plugin]()) {
			if s.Key == prefix+"enabled" {
				s.Default, s.Requires = plugins[id].On, plugins[id].Needs
				s.Description = cmp.Or(plugins[id].Description, s.Description)
			}
			settings = append(settings, s)
		}
		if t := reflect.TypeOf(plugins[id].Settings); t != nil {
			settings = append(settings, leaves(prefix, t.Elem())...)
		}
	}
	return settings
}

// Variable is the environment variable a setting ending -env reads while the file names none:
// STUDIO_ and the setting's key, such as STUDIO_CLOUD_API_KEY for plugins.cloud.api-key-env.
func Variable(key string) string {
	name := strings.TrimSuffix(strings.TrimPrefix(key, "plugins."), "-env")
	return "STUDIO_" + strings.ToUpper(strings.NewReplacer(".", "_", "-", "_").Replace(name))
}

// EnvVar is the environment variable that overrides any scalar/list setting directly:
// STUDIO_ plus its full dotted key uppercased with dots and hyphens as underscores
// (e.g. server.port -> STUDIO_SERVER_PORT, plugins.cloud.enabled -> STUDIO_PLUGINS_CLOUD_ENABLED,
// radiance.api-key-env -> STUDIO_RADIANCE_API_KEY_ENV).
func EnvVar(key string) string {
	return "STUDIO_" + strings.ToUpper(strings.NewReplacer(".", "_", "-", "_").Replace(key))
}

// HasEnv reports whether key is set via its STUDIO_* environment variable.
func HasEnv(key string) bool {
	return strings.TrimSpace(os.Getenv(EnvVar(key))) != ""
}

// parseEnv reads and parses s from its STUDIO_* environment variable when set and non-blank.
func parseEnv(s Setting) (any, bool, error) {
	if !s.Editable() {
		return nil, false, nil
	}
	name := EnvVar(s.Key)
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return nil, false, nil
	}
	switch s.Kind {
	case "text":
		if strings.HasSuffix(s.Key, "-env") && !ValidEnvName(raw) {
			return nil, false, fmt.Errorf("%s: provide an environment variable name such as %s", name, Variable(s.Key))
		}
		return raw, true, nil
	case "number":
		n, err := strconv.Atoi(raw)
		if err != nil {
			return nil, false, fmt.Errorf("%s: invalid integer", name)
		}
		if s.Min != nil && n < *s.Min {
			return nil, false, fmt.Errorf("%s: expected at least %d", name, *s.Min)
		}
		if s.Max != nil && n > *s.Max {
			return nil, false, fmt.Errorf("%s: expected at most %d", name, *s.Max)
		}
		return n, true, nil
	case "switch":
		b, err := strconv.ParseBool(raw)
		if err != nil {
			return nil, false, fmt.Errorf("%s: invalid boolean", name)
		}
		return b, true, nil
	case "list":
		items := []string{}
		for part := range strings.SplitSeq(raw, ",") {
			if trimmed := strings.TrimSpace(part); trimmed != "" {
				items = append(items, trimmed)
			}
		}
		return items, true, nil
	}
	return nil, false, nil
}

// Editable reports whether a setting's kind can be edited in the web app (text, number, switch or list).
func (s Setting) Editable() bool {
	return slices.Contains([]string{"text", "number", "switch", "list"}, s.Kind)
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
		s := Setting{Key: prefix + f.name, Kind: kind(f.Type), App: f.Tag.Get("app") == "true", Saved: f.Tag.Get("app") == "saved", Live: f.Tag.Get("live") == "true", Example: f.Tag.Get("example")}
		if (s.App || s.Saved) && !s.Editable() {
			panic("config: " + s.Key + " is a " + s.Kind + ", which the app can't hold")
		}
		if f.Tag.Get("hint") != "-" {
			s.Description = f.Tag.Get("doc")
		}
		s.Options, s.Needs, s.Unset = f.Tag.Get("options"), f.Tag.Get("needs"), f.Tag.Get("unset")
		s.Required = f.Tag.Get("required") == "true"
		s.Min, s.Max = bound(s.Key, f.Tag, "min"), bound(s.Key, f.Tag, "max")
		if (s.Options != "" && s.Kind != "text" && s.Kind != "list") || ((s.Min != nil || s.Max != nil) && s.Kind != "number") {
			panic("config: " + s.Key + "'s options or bounds don't fit a " + s.Kind)
		}
		if strings.HasSuffix(s.Key, "-env") && s.Example != Variable(s.Key) {
			panic("config: " + s.Key + "'s example isn't " + Variable(s.Key))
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

func bound(key string, tag reflect.StructTag, name string) *int {
	raw, ok := tag.Lookup(name)
	if !ok {
		return nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil {
		panic(fmt.Sprintf("config: %s's %s %q isn't a number", key, name, raw))
	}
	return &n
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
