package queue_test

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestModelPausesAfterRepeatedFailuresUntilResumed(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithCancel(t.Context())
	dir := t.TempDir()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	hub := events.New()
	files, err := media.New(filepath.Join(dir, "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	provider := &failing{err: &radiance.HTTPError{Status: 500, Message: "engine crashed"}}
	video := &failing{err: &radiance.HTTPError{Status: 500, Message: "engine crashed"}}
	q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": provider, "video": video})
	q.SetBreaker(queue.Breaker{After: 2, For: time.Hour})
	t.Cleanup(func() {
		cancel()
		q.Wait()
		db.Close()
	})
	account, err := db.Accounts.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	admit := func() jobs.Job {
		job, err := q.Admit(ctx, account, jobs.Job{Kind: "image", Model: "m", Request: []byte(`{"prompt":"a gum tree"}`)})
		if err != nil {
			t.Fatal(err)
		}
		return job
	}
	until := func(what string, ok func() bool) {
		for deadline := time.Now().Add(5 * time.Second); !ok(); time.Sleep(10 * time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatalf("waited for %s", what)
			}
		}
	}
	for n := range int32(2) {
		admit()
		until("a failure", func() bool { return provider.runs.Load() == n+1 })
	}
	until("the pause", func() bool { return len(q.Paused()) == 1 })
	waiting := admit()
	until("the job to wait", func() bool {
		job, err := db.Jobs.Job(ctx, account.ID, waiting.ID)
		return err == nil && job.Waiting == queue.PausedAfterFailures
	})
	// An image that can't start holds no video back.
	if _, err := q.Admit(ctx, account, jobs.Job{Kind: "video", Model: "v", Request: []byte(`{"prompt":"a gum tree"}`)}); err != nil {
		t.Fatal(err)
	}
	until("the video to run", func() bool { return video.runs.Load() == 1 })
	if err := q.ResumeModel(ctx, "m"); err != nil {
		t.Fatal(err)
	}
	until("the job to run", func() bool { return provider.runs.Load() == 3 })
}

func TestPermanentFailuresDoNotPauseModel(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithCancel(t.Context())
	dir := t.TempDir()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	hub := events.New()
	files, err := media.New(filepath.Join(dir, "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	provider := &failing{err: failures.Permanent{Err: errors.New("prompt refused")}}
	q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": provider})
	q.SetBreaker(queue.Breaker{After: 2, For: time.Hour})
	t.Cleanup(func() {
		cancel()
		q.Wait()
		db.Close()
	})
	account, err := db.Accounts.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	for n := range int32(3) {
		if _, err := q.Admit(ctx, account, jobs.Job{Kind: "image", Model: "m", Request: []byte(`{"prompt":"a gum tree"}`)}); err != nil {
			t.Fatal(err)
		}
		for deadline := time.Now().Add(5 * time.Second); provider.runs.Load() < n+1; time.Sleep(10 * time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatalf("ran %d times, want %d", provider.runs.Load(), n+1)
			}
		}
	}
	if paused := q.Paused(); len(paused) != 0 {
		t.Fatalf("permanent failures paused model: %+v", paused)
	}
}

// A prompt a text model couldn't write runs again on its own model, never counting against it or
// switching to another.
func TestAnUnwrittenPromptSaysNothingOfItsModel(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithCancel(t.Context())
	dir := t.TempDir()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	hub := events.New()
	files, err := media.New(filepath.Join(dir, "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	provider := &failing{}
	q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": provider})
	q.SetBreaker(queue.Breaker{After: 1, For: time.Hour})
	q.AutoRetry(10*time.Millisecond, 1)
	q.SetExpand(func(context.Context, accounts.Account, *jobs.Job, map[string]json.RawMessage) error {
		return failures.Unwritten{Text: "No text model", Err: &radiance.HTTPError{Status: 503, Code: "insufficient_memory"}}
	})
	t.Cleanup(func() {
		cancel()
		q.Wait()
		db.Close()
	})
	failures := make(chan jobs.Job, 8)
	hub.Observe("job.failed", func(_ int64, v any) { failures <- v.(jobs.Job) })
	account, err := db.Accounts.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := q.Admit(ctx, account, jobs.Job{Kind: "image", Model: "m", Request: []byte(`{"prompt":"a gum tree"}`)}); err != nil {
		t.Fatal(err)
	}
	for _, again := range []bool{true, false} {
		select {
		case failed := <-failures:
			if failed.Model != "m" || failed.Error != "No text model" || failed.ErrorCode != "" || (failed.RetryAt != 0) != again {
				t.Fatalf("want a plain failure on its own model, retried %v: %+v", again, failed)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("the job never failed")
		}
	}
	if len(q.Paused()) != 0 || provider.runs.Load() != 0 {
		t.Fatalf("paused %v after %d runs", q.Paused(), provider.runs.Load())
	}
}
