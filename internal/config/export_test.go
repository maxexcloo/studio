package config_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
)

type exportRecord struct {
	Label string `yaml:"label" doc:"A label." example:"Example"`
	URL   string `yaml:"url" doc:"A URL." example:"https://example.org"`
}

type exportPlugin struct {
	Model      string         `yaml:"model" doc:"A model." example:"model" app:"true"`
	Hosts      []string       `yaml:"hosts" doc:"Allowed hosts." example:"[a.example.org]" app:"true"`
	Key        string         `yaml:"api-key-env" doc:"A key." example:"STUDIO_EXPORT_API_KEY"`
	Dashboards []exportRecord `yaml:"dashboards" doc:"Optional links."`
}

func TestExportYAMLIncludesEffectiveNonDefaultsAndNoSecrets(t *testing.T) {
	const (
		radianceSecret = "super-secret-radiance-token-999"
		pluginSecret   = "super-secret-plugin-token-888"
		agentSecret    = "super-secret-agent-token-777"
	)
	t.Setenv("MY_RADIANCE_KEY", radianceSecret)
	t.Setenv("STUDIO_EXPORT_API_KEY", pluginSecret)
	t.Setenv("STUDIO_AGENT_API_KEY", agentSecret)
	t.Setenv("STUDIO_SERVER_PORT", "9090")
	t.Setenv("STUDIO_ASSISTANT_MODEL", "env-assistant")
	t.Setenv("STUDIO_PLUGINS_EXPORT_HOSTS", "a.example.org, b.example.org")

	dir := t.TempDir()
	path := filepath.Join(dir, "studio.yaml")
	if err := os.WriteFile(path, []byte(`
server:
  host: 127.0.0.1
  port: 8787
  public-url: https://studio.example.org
data-dir: /custom/data
auth:
  mode: single-user
radiance:
  url: http://radiance:8000
  api-key-env: MY_RADIANCE_KEY
background:
  captions: true
library:
  adapter-paths:
    custom-lora: /models/loras/custom.safetensors
plugins:
  export:
    enabled: true
    model: file-model
    dashboards:
      - label: Billing
        url: https://billing.example.org
`), 0o600); err != nil {
		t.Fatal(err)
	}
	f, err := config.Read(path)
	if err != nil {
		t.Fatal(err)
	}
	settings := config.Settings(map[string]config.PluginType{
		"export": {Settings: &exportPlugin{}},
		"base":   {On: true},
	})
	stored := map[string]json.RawMessage{
		"models.vision":                json.RawMessage(`"vision-from-db"`),
		"gallery.archive-unrated-days": json.RawMessage(`30`),
		"background.max-per-minute":    json.RawMessage(`12`), // default, should be excluded
	}

	raw, err := f.ExportYAML(settings, stored)
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)

	// Non-default settings from env, YAML and SQLite plus non-scalar blocks are present.
	for _, want := range []string{
		"port: 9090",
		"public-url: https://studio.example.org",
		"data-dir: /custom/data",
		"url: http://radiance:8000",
		"api-key-env: MY_RADIANCE_KEY",
		"model: env-assistant",
		"vision: vision-from-db",
		"archive-unrated-days: 30",
		"custom-lora: /models/loras/custom.safetensors",
		"enabled: true",
		"model: file-model",
		"a.example.org",
		"b.example.org",
		"label: Billing",
		"url: https://billing.example.org",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("exported YAML missing %q:\n%s", want, text)
		}
	}

	// Default-unchanged settings and secret values must never appear.
	for _, forbidden := range []string{
		radianceSecret,
		pluginSecret,
		agentSecret,
		"host: 127.0.0.1",
		"mode: single-user",
		"captions:",
		"max-per-minute:",
		"agent:",
	} {
		if strings.Contains(text, forbidden) {
			t.Errorf("exported YAML should not contain %q:\n%s", forbidden, text)
		}
	}

	// Round-trips cleanly through config.Read + config.Resolve without STUDIO_* overrides or SQLite.
	t.Setenv("STUDIO_SERVER_PORT", "")
	t.Setenv("STUDIO_ASSISTANT_MODEL", "")
	t.Setenv("STUDIO_PLUGINS_EXPORT_HOSTS", "")
	exportedPath := filepath.Join(dir, "exported.yaml")
	if err := os.WriteFile(exportedPath, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	reloaded, err := config.Read(exportedPath)
	if err != nil {
		t.Fatalf("config.Read(exported): %v\n%s", err, text)
	}
	cfg, err := reloaded.Resolve(settings, nil)
	if err != nil {
		t.Fatalf("Resolve(exported): %v\n%s", err, text)
	}
	if cfg.Server.Port != 9090 || cfg.Server.PublicURL != "https://studio.example.org" || cfg.DataDir != "/custom/data" ||
		cfg.Radiance.URL != "http://radiance:8000" || cfg.Radiance.APIKey != radianceSecret ||
		cfg.Assistant.Model != "env-assistant" || cfg.Models.Vision != "vision-from-db" ||
		cfg.Gallery.ArchiveUnratedDays != 30 || cfg.Library.AdapterPaths["custom-lora"] != "/models/loras/custom.safetensors" {
		t.Errorf("round-tripped config mismatch: %+v", cfg)
	}
	p := cfg.Plugins["export"]
	if !p.Enabled || p.Settings["model"] != "file-model" {
		t.Errorf("round-tripped plugin mismatch: %+v", p)
	}
}

func TestExportYAMLAllDefaultsIsValidYAML(t *testing.T) {
	t.Parallel()
	f, err := config.Read("")
	if err != nil {
		t.Fatal(err)
	}
	settings := config.Settings(nil)
	raw, err := f.ExportYAML(settings, nil)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "defaults.yaml")
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	reloaded, err := config.Read(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := reloaded.Resolve(settings, nil); err != nil {
		t.Fatalf("default export did not resolve: %v\n%s", err, raw)
	}
}
