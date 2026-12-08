package main

import (
	"testing"

	"github.com/maxexcloo/studio/internal/config"
)

func TestLibraryRunsInEveryStudio(t *testing.T) {
	registered, configs, err := withLibrary(config.Config{})
	if err != nil || registered["library"] == nil || !configs["library"].Enabled {
		t.Fatalf("Library isn't loaded by default: %v", err)
	}
	if _, _, err := withLibrary(config.Config{Plugins: map[string]config.Plugin{"library": {Enabled: true}}}); err == nil {
		t.Fatal("plugins.library was accepted")
	}
}
