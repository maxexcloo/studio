package queue_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"io"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

const onePixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=="

// streamer streams an image as Radiance does, with no upstream ID, or holds the stream open.
type streamer struct{ hold atomic.Bool }

func (s *streamer) Run(ctx context.Context, job jobs.Job, reporter *queue.Reporter) error {
	reporter.Submitted()
	if s.hold.Load() {
		<-ctx.Done()
		return ctx.Err()
	}
	data, _ := base64.StdEncoding.DecodeString(onePixel)
	return reporter.Save(ctx, media.Input{Body: io.NopCloser(bytes.NewReader(data)), Record: items.Media{
		AccountID: job.AccountID, Kind: "image", MIME: "image/png", Width: 1, Height: 1}})
}

func (*streamer) Cancel(context.Context, jobs.Job) error { return nil }

// A run a stop of Studio cuts goes back to wait and starts again each time; one cut without a
// stop, as by a crash, starts again once and fails when cut again.
func TestInterruptedRunStartsAgain(t *testing.T) {
	dir := t.TempDir()
	// A stand-in ffmpeg writes the thumbnail.
	if err := os.WriteFile(filepath.Join(dir, "ffmpeg"), []byte("#!/bin/sh\nfor path do :; done\nif [ \"$path\" = \"-\" ]; then printf thumb; else printf thumb > \"$path\"; fi\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	hub := events.New()
	files, err := media.New(filepath.Join(dir, "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	provider := &streamer{}
	provider.hold.Store(true)
	account, err := db.Accounts.Account(t.Context(), "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	// start runs a queue until stop, as one run of Studio.
	start := func() (*queue.Queue, func()) {
		ctx, cancel := context.WithCancel(t.Context())
		q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": provider})
		if err := q.Resume(); err != nil {
			t.Fatal(err)
		}
		return q, func() { cancel(); q.Wait() }
	}
	status := func(id int64) jobs.Job {
		t.Helper()
		for range 200 {
			job, err := db.Jobs.Job(t.Context(), account.ID, id)
			if err != nil {
				t.Fatal(err)
			}
			if job.Status != "queued" && (job.Status != "running" || provider.hold.Load()) {
				return job
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("job %d didn't settle", id)
		return jobs.Job{}
	}
	interrupt := func(id int64) *queue.Queue {
		t.Helper()
		q, stop := start()
		if job := status(id); job.Status != "running" {
			t.Fatalf("job is %s, want running", job.Status)
		}
		stop()
		return q
	}

	q, stop := start()
	job, err := q.Admit(t.Context(), account, jobs.Job{Kind: "image", Model: "flux", Request: []byte(`{"prompt":"a gum tree"}`)})
	if err != nil {
		t.Fatal(err)
	}
	if status(job.ID).Status != "running" {
		t.Fatal("job didn't start")
	}
	stop()
	provider.hold.Store(false)
	_, stop = start()
	if got := status(job.ID); got.Status != "done" {
		t.Fatalf("after one restart the job is %s (%q), want done", got.Status, got.Error)
	}
	stop()

	provider.hold.Store(true)
	q, stop = start()
	again, err := q.Admit(t.Context(), account, jobs.Job{Kind: "image", Model: "flux", Request: []byte(`{"prompt":"a gum tree"}`)})
	if err != nil {
		t.Fatal(err)
	}
	status(again.ID)
	stop()
	for range 3 {
		if err := interrupt(again.ID).Requeue(t.Context()); err != nil {
			t.Fatal(err)
		}
		if waiting, err := db.Jobs.Job(t.Context(), account.ID, again.ID); err != nil || waiting.StartedAt != 0 {
			t.Fatalf("a run sent back to wait started at %d: %v", waiting.StartedAt, err)
		}
	}
	interrupt(again.ID)
	_, stop = start()
	defer stop()
	if got := status(again.ID); got.Status != "failed" || got.Error != "Studio restarted twice during this run — try again" {
		t.Fatalf("after a second restart the job is %s (%q), want failed", got.Status, got.Error)
	}
}
