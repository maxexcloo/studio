package main

import (
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
)

func TestLibraryRunsInEveryStudio(t *testing.T) {
	t.Parallel()
	if err := checkPlugins(config.Config{}, plugin.Services{}); err != nil {
		t.Fatalf("Library didn't load by default: %v", err)
	}
	if err := checkPlugins(config.Config{Plugins: map[string]config.Plugin{"library": {Enabled: true}}}, plugin.Services{}); err == nil {
		t.Fatal("plugins.library was accepted")
	}
}
