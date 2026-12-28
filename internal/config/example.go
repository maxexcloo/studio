package config

import (
	"bytes"
	"cmp"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"
)

const exampleHeader = `# Studio's configuration, generated from the settings it documents (internal/config and each
# plugin's settings type; go test ./cmd/studio -run Example -update). Studio runs without a file:
# every key is optional and shows its default or an example.
#
# Precedence (highest to lowest):
#   1. Environment variables (STUDIO_<KEY>, e.g. STUDIO_SERVER_PORT, STUDIO_PLUGINS_CLOUD_ENABLED)
#   2. studio.yaml (when writable on disk, edits in Administration write back here)
#   3. In-app settings stored in SQLite (Administration)
#   4. Defaults
#
# Settings marked (app) can also be edited in Administration even with a read-only studio.yaml;
# values set in a read-only file or environment variable show locked. Secrets are named by
# environment variable, never written here: each setting ending -env shows the variable Studio
# reads by itself, and naming another makes that one required.
#
#   studio --config studio.yaml --check
#
# validates a file and serves nothing; studio --config studio.yaml serves Studio.
`

// Example is config/studio.example.yaml: every key commented out, documented and showing its
// default or example.
func Example(plugins map[string]PluginType) []byte {
	pluginField, _ := reflect.TypeFor[Config]().FieldByName("Plugins")
	var b bytes.Buffer
	b.WriteString(exampleHeader)
	for _, f := range documented(reflect.TypeFor[Config]()) {
		b.WriteString("\n")
		writeField(&b, 0, f)
	}
	b.WriteString("\n")
	comment(&b, 0, pluginField)
	b.WriteString("# plugins:\n")
	for _, id := range slices.Sorted(maps.Keys(plugins)) {
		fmt.Fprintf(&b, "#   %s:\n", id)
		enabled := documented(reflect.TypeFor[Plugin]())[0]
		wrap(&b, 2, cmp.Or(plugins[id].Description, enabled.Tag.Get("doc"))+" (app)")
		fmt.Fprintf(&b, "#     enabled: %t\n", plugins[id].On)
		if t := reflect.TypeOf(plugins[id].Settings); t != nil {
			for _, f := range documented(t.Elem()) {
				writeField(&b, 2, f)
			}
		}
	}
	return b.Bytes()
}

func writeField(b *bytes.Buffer, depth int, f field) {
	comment(b, depth, f.StructField)
	pad := strings.Repeat("  ", depth)
	if inner, ok := block(f.Type); ok {
		fmt.Fprintf(b, "# %s%s:\n", pad, f.name)
		for _, sub := range documented(inner) {
			writeField(b, depth+1, sub)
		}
		return
	}
	if f.Type.Kind() == reflect.Slice && f.Type.Elem().Kind() == reflect.Struct {
		fmt.Fprintf(b, "# %s%s:\n", pad, f.name)
		for i, sub := range documented(f.Type.Elem()) {
			comment(b, depth+2, sub.StructField)
			dash := "  "
			if i == 0 {
				dash = "- "
			}
			fmt.Fprintf(b, "# %s  %s%s: %s\n", pad, dash, sub.name, value(sub))
		}
		return
	}
	fmt.Fprintf(b, "# %s%s: %s\n", pad, f.name, value(f))
}

func value(f field) string {
	if v, ok := f.Tag.Lookup("default"); ok {
		return v
	}
	return f.Tag.Get("example")
}

// comment writes a field's doc wrapped to 100 columns, with what only someone typing the file needs,
// marking app settings.
func comment(b *bytes.Buffer, depth int, f reflect.StructField) {
	doc := f.Tag.Get("doc")
	// How any hour is typed, which the app's own choices show in place of.
	if f.Tag.Get("options") == "hours" {
		doc += " 00:00-00:00 is any hour."
	}
	if f.Tag.Get("app") == "true" {
		doc += " (app)"
	}
	wrap(b, depth, doc)
}

// wrap writes doc as comment lines of at most 100 characters.
func wrap(b *bytes.Buffer, depth int, doc string) {
	prefix := "# " + strings.Repeat("  ", depth) + "# "
	line := prefix
	for word := range strings.FieldsSeq(doc) {
		if len(line)+len(word) > 100 && line != prefix {
			b.WriteString(strings.TrimRight(line, " ") + "\n")
			line = prefix
		}
		line += word + " "
	}
	b.WriteString(strings.TrimRight(line, " ") + "\n")
}
