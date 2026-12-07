package config_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
)

type fixturePlugin struct {
	Model string `yaml:"model" app:"A model."`
	Key   string `yaml:"api-key-env"`
}

func file(t *testing.T, yaml string) config.File {
	t.Helper()
	t.Setenv("RADIANCE_API_KEY", "fixture")
	path := filepath.Join(t.TempDir(), "studio.yaml")
	if err := os.WriteFile(path, []byte(`
server: { host: 127.0.0.1, port: 8787, public-url: "http://localhost:8787" }
data-dir: /data
auth: { mode: single-user }
radiance: { url: "http://radiance", api-key-env: RADIANCE_API_KEY }
`+yaml), 0o600); err != nil {
		t.Fatal(err)
	}
	f, err := config.Read(path)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func TestSettingsListAppSettingsOnly(t *testing.T) {
	keys := map[string]config.Setting{}
	for _, s := range config.Settings(map[string]any{"fixture": &fixturePlugin{}, "bare": nil}) {
		keys[s.Key] = s
	}
	for _, key := range []string{"assistant-model", "background.max-per-minute", "plugins.bare.enabled", "plugins.fixture.enabled", "plugins.fixture.model"} {
		if _, ok := keys[key]; !ok {
			t.Errorf("missing %s", key)
		}
	}
	// Listening, sign-in, data and secrets stay file-only.
	for _, key := range []string{"server.port", "data-dir", "auth.mode", "radiance.url", "radiance.api-key-env", "plugins.fixture.api-key-env"} {
		if _, ok := keys[key]; ok {
			t.Errorf("%s is an app setting", key)
		}
	}
	if s := keys["background.max-per-minute"]; s.Kind != "number" || s.Default != float64(12) {
		t.Errorf("max-per-minute: %+v", s)
	}
}

func TestFileWinsOverStoredSettings(t *testing.T) {
	f := file(t, `
assistant-model: from-file
plugins:
  fixture: { enabled: true, api-key-env: KEY }
`)
	settings := config.Settings(map[string]any{"fixture": &fixturePlugin{}, "other": nil})
	stored := map[string]json.RawMessage{
		"assistant-model":         json.RawMessage(`"from-app"`),
		"gallery.vision-model":    json.RawMessage(`"vision"`),
		"plugins.fixture.enabled": json.RawMessage(`false`),
		"plugins.fixture.model":   json.RawMessage(`"model"`),
		"plugins.other.enabled":   json.RawMessage(`true`),
	}
	c, err := f.Resolve(settings, stored)
	if err != nil {
		t.Fatal(err)
	}
	if c.AssistantModel != "from-file" || c.Gallery.VisionModel != "vision" || c.Background.MaxPerMinute != 12 {
		t.Errorf("resolved %q, %q, %d", c.AssistantModel, c.Gallery.VisionModel, c.Background.MaxPerMinute)
	}
	if p := c.Plugins["fixture"]; !p.Enabled || p.Settings["model"] != "model" || p.Settings["api-key-env"] != "KEY" {
		t.Errorf("fixture plugin %+v", p)
	}
	if !c.Plugins["other"].Enabled {
		t.Error("a stored setting enables a plugin the file leaves out")
	}
	values := f.Values(settings, stored)
	for key, source := range map[string]string{"assistant-model": "file", "gallery.vision-model": "app", "plugins.fixture.enabled": "file",
		"background.max-per-minute": "default"} {
		if values[key].Source != source {
			t.Errorf("%s from %q, want %s", key, values[key].Source, source)
		}
	}
	if _, ok := values["gallery.embedding-model"]; ok {
		t.Error("an unset setting has a value")
	}
	if !f.Has("plugins.fixture.enabled") || f.Has("plugins.fixture.model") {
		t.Error("Has misreads the file")
	}
}

func TestResolveStaysStrict(t *testing.T) {
	f := file(t, "unknown: true\n")
	if _, err := f.Resolve(config.Settings(nil), nil); err == nil {
		t.Error("an unknown key loaded")
	}
	f = file(t, "")
	stored := map[string]json.RawMessage{"background.max-per-minute": json.RawMessage(`"many"`)}
	if _, err := f.Resolve(config.Settings(nil), stored); err == nil {
		t.Error("a stored value of the wrong type loaded")
	}
	stored = map[string]json.RawMessage{"background.window": json.RawMessage(`"later"`)}
	if _, err := f.Resolve(config.Settings(nil), stored); err == nil {
		t.Error("an invalid stored window loaded")
	}
}
