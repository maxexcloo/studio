package main

import (
	"flag"
	"os"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
)

var update = flag.Bool("update", false, "rewrite config/studio.example.yaml")

// The example is generated from the documented settings, so the two can't drift.
func TestExampleMatchesSettings(t *testing.T) {
	const path = "../../config/studio.example.yaml"
	want := config.Example(plugin.SettingTypes(plugins))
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
	if _, err := file.Resolve(config.Settings(plugin.SettingTypes(plugins)), nil); err != nil {
		t.Errorf("the example doesn't load: %v", err)
	}
}
