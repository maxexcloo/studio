package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/pem"
	"flag"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins"
	"go.yaml.in/yaml/v4"
)

var update = flag.Bool("update", false, "rewrite config/studio.example.yaml")

// The example is generated from the documented settings, so the two can't drift.
func TestExampleMatchesSettings(t *testing.T) {
	t.Parallel()
	const path = "../../config/studio.example.yaml"
	want := config.Example(plugin.SettingTypes(plugins.All))
	if *update {
		if err := os.WriteFile(path, want, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(want) {
		t.Error("config/studio.example.yaml is out of date; run go test ./cmd/studio -run Example -update")
	}
	file, err := config.Read(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := file.Resolve(config.Settings(plugin.SettingTypes(plugins.All)), nil); err != nil {
		t.Errorf("the example doesn't load: %v", err)
	}
}

// The samples in config load as Studio reads them: compose's studio.yaml and the one in
// kubernetes.yaml's ConfigMap.
func TestSamplesLoad(t *testing.T) {
	for _, name := range []string{"STUDIO_RADIANCE_API_KEY", "STUDIO_AGENT_API_KEY", "STUDIO_CLOUD_API_KEY", "STUDIO_AUTH_CLIENT_SECRET"} {
		t.Setenv(name, "sample")
	}
	manifest, err := os.ReadFile("../../config/kubernetes.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var configMap struct {
		Data map[string]string `yaml:"data"`
	}
	if err := yaml.Unmarshal(manifest, &configMap); err != nil {
		t.Fatal(err)
	}
	kubernetes := filepath.Join(t.TempDir(), "studio.yaml")
	if err := os.WriteFile(kubernetes, []byte(configMap.Data["studio.yaml"]), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"../../config/studio.yaml", kubernetes} {
		file, err := config.Read(path)
		if err != nil {
			t.Fatal(err)
		}
		cfg, err := file.Resolve(config.Settings(plugin.SettingTypes(plugins.All)), nil)
		if err == nil {
			err = checkPlugins(cfg, plugin.Services{})
		}
		if err != nil {
			t.Errorf("%s doesn't load: %v", path, err)
		}
	}
}

// With no file, no Radiance and no models chosen, the plugins on by default configure.
func TestDefaultPluginsConfigure(t *testing.T) {
	t.Parallel()
	file, err := config.Read("")
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := file.Resolve(config.Settings(plugin.SettingTypes(plugins.All)), nil)
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.Plugins["dream"].Enabled || !cfg.Plugins["taste"].Enabled {
		t.Error("Dream and Taste should be on by default")
	}
	if err := checkPlugins(cfg, plugin.Services{}); err != nil {
		t.Error(err)
	}
}

// Every plugin configures from the example's settings with no services, as --check and a settings
// check run it: Configure reads settings and declares, and leaves work to Init.
func TestExamplePluginsConfigureWithoutServices(t *testing.T) {
	example := string(config.Example(plugin.SettingTypes(plugins.All)))
	for _, match := range regexp.MustCompile(`-env: (\w+)`).FindAllStringSubmatch(example, -1) {
		t.Setenv(match[1], strings.Repeat("k", 32))
	}
	private, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(private)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("STUDIO_PUSH_APNS_KEY", string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})))
	example = regexp.MustCompile(`(?m)^# ?`).ReplaceAllString(example, "")
	_, example, _ = strings.Cut(example, "\nplugins:\n")
	example = "models:\n  embedding: embedding-model\nplugins:\n" + example
	example = strings.ReplaceAll(example, "enabled: false", "enabled: true")
	path := filepath.Join(t.TempDir(), "studio.yaml")
	if err := os.WriteFile(path, []byte(example), 0o600); err != nil {
		t.Fatal(err)
	}
	file, err := config.Read(path)
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := file.Resolve(config.Settings(plugin.SettingTypes(plugins.All)), nil)
	if err != nil {
		t.Fatal(err)
	}
	for id := range plugins.All {
		if !cfg.Plugins[id].Enabled {
			t.Errorf("the example leaves %s off", id)
		}
	}
	if err := checkPlugins(cfg, plugin.Services{}); err != nil {
		t.Error(err)
	}
	// A plugin another needs can't be off while that one is on.
	for id, kind := range plugin.SettingTypes(plugins.All) {
		for _, need := range kind.Needs {
			off := cfg
			off.Plugins = maps.Clone(cfg.Plugins)
			off.Plugins[need] = config.Plugin{}
			if err := checkPlugins(off, plugin.Services{}); err == nil {
				t.Errorf("%s ran without %s", id, need)
			}
		}
	}
}
