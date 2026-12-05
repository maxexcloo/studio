package main

import (
	"context"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
)

func TestImportMarkerWakesRunningStudio(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	markers := make(chan struct{}, 1)
	hub := events.New()
	hub.Observe("legacy.imported", func(int64, any) {
		select {
		case markers <- struct{}{}:
		default:
		}
	})
	stopped := make(chan struct{})
	path := t.TempDir()
	go func() { defer close(stopped); watchImports(ctx, path, hub) }()
	defer func() { cancel(); <-stopped }()
	wait := func() {
		t.Helper()
		select {
		case <-markers:
		case <-time.After(3 * time.Second):
			t.Fatal("Studio did not observe an import notification")
		}
	}
	wait()
	if err := notifyImport(path); err != nil {
		t.Fatal(err)
	}
	wait()
}
