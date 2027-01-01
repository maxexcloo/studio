package queue_test

import (
	"context"
	"errors"
	"path/filepath"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

type failing struct {
	err  error
	runs atomic.Int32
}

func (f *failing) Run(_ context.Context, _ jobs.Job, reporter *queue.Reporter) error {
	_, err := reporter.Submit(func(context.Context) (string, error) {
		f.runs.Add(1)
		return "", f.err
	})
	return err
}

func (*failing) Cancel(context.Context, jobs.Job) error { return nil }

func TestFailedJobsRunAgainUnlessTheFailureWouldRecur(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		err        error
		runs       int32
		firstRetry bool
	}{
		"temporary":      {&radiance.HTTPError{Status: 503}, 2, true},
		"failed":         {&radiance.HTTPError{Status: 500, Message: "the run failed"}, 2, true},
		"refused":        {&radiance.HTTPError{Status: 400, Message: "bad size"}, 1, false},
		"refused prompt": {failures.Permanent{Err: errors.New("the provider refused the prompt")}, 1, false},
		"no memory":      {&radiance.HTTPError{Status: 503, Code: "insufficient_memory"}, 2, true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			synctest.Test(t, func(t *testing.T) {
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
				var first atomic.Int64
				hub.Observe("job.failed", func(_ int64, v any) {
					first.CompareAndSwap(0, v.(jobs.Job).RetryAt+1)
				})
				provider := &failing{err: test.err}
				q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": provider})
				q.AutoRetry(50*time.Millisecond, 1)
				t.Cleanup(func() {
					cancel()
					q.Wait()
					db.Close()
				})
				account, err := db.Accounts.Account(ctx, "fixture", "Fixture")
				if err != nil {
					t.Fatal(err)
				}
				if _, err := q.Admit(ctx, account, jobs.Job{Kind: "image", Model: "m", Request: []byte(`{"prompt":"a gum tree"}`)}); err != nil {
					t.Fatal(err)
				}
				for deadline := time.Now().Add(5 * time.Second); provider.runs.Load() < test.runs; time.Sleep(10 * time.Millisecond) {
					if time.Now().After(deadline) {
						t.Fatalf("ran %d times, want %d", provider.runs.Load(), test.runs)
					}
				}
				time.Sleep(300 * time.Millisecond)
				if got := provider.runs.Load(); got != test.runs {
					t.Fatalf("ran %d times, want %d", got, test.runs)
				}
				if scheduled := first.Load() > 1; scheduled != test.firstRetry {
					t.Fatalf("first failure announced a retry: %v, want %v", scheduled, test.firstRetry)
				}
			})
		})
	}
}

func TestRestartKeepsAFailedJobsRetryWait(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		dir := t.TempDir()
		db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.db"))
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		hub := events.New()
		files, err := media.New(filepath.Join(dir, "studio"), db, hub)
		if err != nil {
			t.Fatal(err)
		}
		account, err := db.Accounts.Account(ctx, "fixture", "Fixture")
		if err != nil {
			t.Fatal(err)
		}
		first := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": &failing{err: &radiance.HTTPError{Status: 503}}})
		first.AutoRetry(time.Hour, 1)
		job, err := first.Admit(ctx, account, jobs.Job{Kind: "image", Model: "m", Request: []byte(`{"prompt":"a gum tree"}`)})
		if err != nil {
			t.Fatal(err)
		}
		for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(10 * time.Millisecond) {
			if failed, err := db.Jobs.Job(ctx, account.ID, job.ID); err != nil {
				t.Fatal(err)
			} else if failed.RetryAt > 0 {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("failed job never waited to retry")
			}
		}

		provider := &failing{err: &radiance.HTTPError{Status: 400}}
		second := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": provider})
		t.Cleanup(second.Wait)
		if err := second.Resume(); err != nil {
			t.Fatal(err)
		}
		// The hour's wait was kept, so the job has not run again yet.
		time.Sleep(200 * time.Millisecond)
		if got := provider.runs.Load(); got != 0 {
			t.Fatalf("ran %d times before its wait was over", got)
		}
		if err := db.Jobs.SetRetry(ctx, job.ID, time.Now().Add(100*time.Millisecond).UnixMilli(), 0); err != nil {
			t.Fatal(err)
		}
		if err := second.Resume(); err != nil {
			t.Fatal(err)
		}
		for deadline := time.Now().Add(5 * time.Second); provider.runs.Load() < 1; time.Sleep(10 * time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatal("job never ran again after the restart")
			}
		}
	})
}
