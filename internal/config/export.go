package config

import (
	"bytes"
	"encoding/json"
	"math"
	"reflect"
	"slices"
	"strings"

	"go.yaml.in/yaml/v4"
)

const exportHeader = "# Exported from Studio. Secrets are referenced by environment variable name only.\n"

// ExportYAML builds a readable studio.yaml from the effective configuration across environment
// variables, studio.yaml and SQLite, keeping only non-default settings and any non-scalar blocks
// (maps and record lists) present in studio.yaml. Secret values are never written; -env keys emit
// only their environment variable name.
func (f File) ExportYAML(settings []Setting, stored map[string]json.RawMessage) ([]byte, error) {
	fileTree := f.snapshot()
	values, err := f.values(settings, stored)
	if err != nil {
		return nil, err
	}
	out := map[string]any{}

	// Preserve non-scalar blocks (such as adapter-paths, text-credits and dashboards) from studio.yaml.
	for _, s := range settings {
		if s.Editable() {
			continue
		}
		raw, ok := lookup(fileTree, s.Key)
		if !ok || raw == nil || isEmptyComposite(raw) {
			continue
		}
		assign(out, s.Key, cloneValue(raw))
	}

	// Write non-default scalar and list settings first so optional parent blocks exist before
	// checking whether their -env keys belong in the export.
	var envKeys []Setting
	for _, s := range settings {
		if !s.Editable() {
			continue
		}
		if strings.HasSuffix(s.Key, "-env") {
			envKeys = append(envKeys, s)
			continue
		}
		v, ok := values[s.Key]
		if !ok || v.Source == "" || v.Source == "default" {
			continue
		}
		norm, keep := normalizeExportValue(s, v.Value)
		if !keep || sameSettingValue(s, norm, s.Default) {
			continue
		}
		assign(out, s.Key, norm)
	}

	// Write explicitly configured -env variable names (never resolved secrets), skipping keys
	// whose optional parent block has no other settings.
	for _, s := range envKeys {
		v, ok := values[s.Key]
		if !ok || v.Source == "" || v.Source == "default" {
			continue
		}
		name, ok := v.Value.(string)
		if !ok || !ValidEnvName(name) {
			continue
		}
		if isOptionalBlock(s.Key) {
			block, _ := lookup(out, s.Key[:strings.LastIndex(s.Key, ".")])
			if _, used := block.(map[string]any); !used {
				continue
			}
		}
		assign(out, s.Key, name)
	}

	var buf bytes.Buffer
	buf.WriteString(exportHeader)
	if len(out) == 0 {
		buf.WriteString("# Every setting is currently at its default.\n")
		return buf.Bytes(), nil
	}
	buf.WriteByte('\n')
	enc := yaml.NewEncoder(&buf)
	enc.SetIndent(2)
	if err := enc.Encode(out); err != nil {
		return nil, err
	}
	if err := enc.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func normalizeExportValue(s Setting, raw any) (any, bool) {
	if raw == nil {
		return nil, false
	}
	switch s.Kind {
	case "text":
		v, ok := raw.(string)
		return v, ok && v != ""
	case "number":
		n, ok := asInt(raw)
		return n, ok
	case "switch":
		v, ok := raw.(bool)
		return v, ok
	case "list":
		items, ok := asStringSlice(raw)
		return items, ok && len(items) > 0
	default:
		return raw, true
	}
}

func sameSettingValue(s Setting, value, def any) bool {
	if def == nil {
		return false
	}
	switch s.Kind {
	case "number":
		a, okA := asInt(value)
		b, okB := asInt(def)
		return okA && okB && a == b
	case "list":
		a, okA := asStringSlice(value)
		b, okB := asStringSlice(def)
		return okA && okB && slices.Equal(a, b)
	default:
		return reflect.DeepEqual(value, def)
	}
}

func asInt(raw any) (int, bool) {
	switch v := raw.(type) {
	case int:
		return v, true
	case int64:
		return int(v), true
	case uint64:
		if v > math.MaxInt {
			return 0, false
		}
		return int(v), true
	case float64:
		if math.Trunc(v) != v {
			return 0, false
		}
		return int(v), true
	default:
		return 0, false
	}
}

func asStringSlice(raw any) ([]string, bool) {
	switch v := raw.(type) {
	case []string:
		return slices.Clone(v), true
	case []any:
		out := make([]string, 0, len(v))
		for _, item := range v {
			text, ok := item.(string)
			if !ok {
				return nil, false
			}
			out = append(out, text)
		}
		return out, true
	default:
		return nil, false
	}
}

func isEmptyComposite(raw any) bool {
	switch v := raw.(type) {
	case map[string]any:
		return len(v) == 0
	case []any:
		return len(v) == 0
	default:
		return false
	}
}

func cloneValue(raw any) any {
	switch v := raw.(type) {
	case map[string]any:
		out := make(map[string]any, len(v))
		for k, item := range v {
			out[k] = cloneValue(item)
		}
		return out
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = cloneValue(item)
		}
		return out
	default:
		return v
	}
}
