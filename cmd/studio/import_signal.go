package main

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"

	"github.com/fsnotify/fsnotify"
	"github.com/maxexcloo/studio/internal/events"
)

const importMarker = ".studio-imported"

func notifyImport(directory string) error {
	return os.WriteFile(filepath.Join(directory, importMarker), []byte{'\n'}, 0o600)
}

func watchImports(ctx context.Context, directory string, hub *events.Hub) {
	watcher, err := fsnotify.NewWatcher()
	if err != nil {
		slog.Warn("Watch legacy imports", "error", err)
		return
	}
	defer watcher.Close()
	if err = watcher.Add(directory); err != nil {
		slog.Warn("Watch legacy imports", "error", err)
		return
	}
	// Drain once after subscribing so an import during startup cannot be missed.
	hub.Publish(0, "legacy.imported", nil)
	for {
		select {
		case <-ctx.Done():
			return
		case event, ok := <-watcher.Events:
			if !ok {
				return
			}
			if filepath.Base(event.Name) == importMarker && (event.Has(fsnotify.Create) || event.Has(fsnotify.Write)) {
				hub.Publish(0, "legacy.imported", nil)
			}
		case err, ok := <-watcher.Errors:
			if !ok {
				return
			}
			slog.Warn("Watch legacy imports", "error", err)
			hub.Publish(0, "legacy.imported", nil)
		}
	}
}
