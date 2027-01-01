package config_test

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
)

// A studio.yaml from before the roles still sets them, below anything set for a role itself.
func TestOldModelKeysSetTheirRoles(t *testing.T) {
	settings := config.Settings(map[string]config.PluginType{"dream": {On: true}})
	const text, background = "models.text", "models.background-text"
	for name, c := range map[string]struct {
		yaml, stored, variable string
		text, background       string
	}{
		"both":                      {"assistant: { model: local, away-model: small }\n", "", "", "local", "small"},
		"a role in the file":        {"assistant: { model: local }\nmodels: { text: new }\n", "", "", "new", ""},
		"a role in the app":         {"assistant: { model: local }\n", "app", "", "app", ""},
		"a variable":                {"assistant: { model: local }\n", "", "named", "named", ""},
		"Dream's writer":            {"plugins: { dream: { writer-model: writer, models: [m] } }\n", "", "", "", "writer"},
		"Dream's writer, unused":    {"assistant: { model: local }\nplugins: { dream: { writer-model: writer } }\n", "", "", "local", ""},
		"an empty block of the old": {"assistant:\n", "", "", "", ""},
	} {
		t.Run(name, func(t *testing.T) {
			if c.variable != "" {
				t.Setenv(config.EnvVar("assistant.model"), c.variable)
			}
			stored := map[string]json.RawMessage{}
			if c.stored != "" {
				stored[text] = json.RawMessage(`"` + c.stored + `"`)
			}
			got, err := file(t, c.yaml).Resolve(settings, stored)
			if err != nil {
				t.Fatal(err)
			}
			if got.Models.Text != c.text || got.Models.BackgroundText != c.background {
				t.Errorf("text %q, background %q", got.Models.Text, got.Models.BackgroundText)
			}
		})
	}
	f := file(t, "assistant: { model: local, away-model: small }\nplugins: { dream: { models: [m] } }\n")
	if models, ok := f.OldDreamModels(); !ok || len(models) != 1 || models[0] != "m" {
		t.Errorf("Dream's models are %v, %v", models, ok)
	}
	if err := f.WriteSetting(text, "chosen"); err != nil {
		t.Fatal(err)
	}
	if err := f.WriteSetting(background, nil); err != nil {
		t.Fatal(err)
	}
	got, err := f.Resolve(settings, nil)
	if err != nil || got.Models.Text != "chosen" || got.Models.BackgroundText != "" || f.Has("assistant.model") || f.Has("assistant.away-model") {
		t.Errorf("after setting the roles got %+v: %v", got.Models, err)
	}
}

// A studio.yaml or environment that still names the benchmark Studio dropped starts it, and is told so.
func TestTheDroppedBenchmarkSettingIsIgnored(t *testing.T) {
	settings := config.Settings(nil)
	for name, c := range map[string]struct{ yaml, variable, better string }{
		"alone in the file":    {"benchmarks: { microbenchmark: \"http://bench:9000\" }\n", "", "betterbench"},
		"beside one that's on": {"benchmarks: { microbenchmark: old, betterbench: \"http://bench:9000\" }\n", "", "http://bench:9000"},
		"a variable":           {"", "old", "betterbench"},
	} {
		t.Run(name, func(t *testing.T) {
			if c.variable != "" {
				t.Setenv(config.EnvVar(config.MicroBenchmark), c.variable)
			}
			f := file(t, c.yaml)
			got, err := f.Resolve(settings, nil)
			if err != nil || got.Benchmarks.BetterBench != c.better {
				t.Errorf("benchmarks are %+v: %v", got.Benchmarks, err)
			}
			if gone := f.Retired(); !slices.Equal(gone, []string{config.MicroBenchmark}) {
				t.Errorf("named as gone: %v", gone)
			}
		})
	}
}
