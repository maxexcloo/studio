package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/appsettings"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestAValueTheAppSavedGoesOnceStudioYAMLSetsItsKey(t *testing.T) {
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := db.Settings.KeepSettings(t.Context(), map[string]json.RawMessage{
		"generation.pause-minutes":  json.RawMessage("90"),
		"generation.retry-attempts": json.RawMessage("4"),
		"generation.upscale-runs":   json.RawMessage("2"),
	}); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "studio.yaml")
	if err := os.WriteFile(path, []byte("generation: { retry-attempts: 2, upscale-runs: 3 }\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	file, err := config.Read(path)
	if err != nil {
		t.Fatal(err)
	}
	stored, err := db.Settings.All(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if err := carrySaved(t.Context(), db, &appsettings.Settings{File: file, List: config.Settings(nil)}, stored); err != nil {
		t.Fatal(err)
	}
	left, err := db.Settings.All(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := left["generation.retry-attempts"]; ok {
		t.Error("a value studio.yaml took over is still stored")
	}
	if string(left["generation.pause-minutes"]) != "90" || string(left["generation.upscale-runs"]) != "2" {
		t.Errorf("left %s", left)
	}
}
