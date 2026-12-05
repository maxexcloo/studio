package queue_test

import (
	"context"
	"math"
	"path/filepath"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

// staller waits upstream for queued, reports progress each step, then hangs until stopped. Its
// Cancel waits for cancelled to close when that is set. A streamed run has no upstream ID, as
// Radiance image streams don't.
type staller struct {
	streamed  bool
	queued    time.Duration
	steps     int
	step      time.Duration
	cancelled chan struct{}

	mu       sync.Mutex
	runs     int
	stopping chan struct{}
}

func (s *staller) Run(ctx context.Context, _ store.Job, reporter *queue.Reporter) error {
	s.mu.Lock()
	s.runs++
	s.mu.Unlock()
	if s.streamed {
		reporter.Submitted()
	} else if _, err := reporter.Submit(func(context.Context) (string, error) { return "upstream", nil }); err != nil {
		return err
	}
	time.Sleep(s.queued)
	for i := range s.steps + 1 {
		if i > 0 {
			time.Sleep(s.step)
		}
		if err := reporter.Progress(i + 1); err != nil {
			return err
		}
	}
	<-ctx.Done()
	return ctx.Err()
}

func (s *staller) Cancel(context.Context, store.Job) error {
	if s.cancelled != nil {
		close(s.stopping)
		<-s.cancelled
	}
	return nil
}

func (s *staller) count() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.runs
}

type stallFixture struct {
	ctx     context.Context
	db      *store.Store
	q       *queue.Queue
	account store.Account
	job     store.Job
}

// stallQueue admits one image job to a queue running provider; call it inside a synctest bubble.
func stallQueue(t *testing.T, provider queue.Provider) stallFixture {
	ctx, cancel := context.WithCancel(t.Context())
	dir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	hub := events.New()
	files, err := media.New(filepath.Join(dir, "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": provider})
	t.Cleanup(func() {
		cancel()
		q.Wait()
		db.Close()
	})
	account, err := db.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	job, err := q.Admit(ctx, account, store.Job{Kind: "image", Model: "flux", Request: []byte(`{"prompt":"a gum tree"}`)})
	if err != nil {
		t.Fatal(err)
	}
	return stallFixture{ctx, db, q, account, job}
}

func (f stallFixture) jobs(t *testing.T) []store.Job {
	t.Helper()
	jobs, err := f.db.ListJobs(f.ctx, f.account.ID, 0, math.MaxInt64, 10)
	if err != nil {
		t.Fatal(err)
	}
	return jobs
}

func (f stallFixture) status(t *testing.T, id int64) store.Job {
	t.Helper()
	job, err := f.db.Job(f.ctx, f.account.ID, id)
	if err != nil {
		t.Fatal(err)
	}
	return job
}

func TestStalledJobRetriesOnceThenFails(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		provider := &staller{}
		f := stallQueue(t, provider)
		time.Sleep(11 * time.Minute)
		synctest.Wait()
		if got := f.status(t, f.job.ID); got.Status != "failed" || got.Error != "Stopped: no progress for 10 min." {
			t.Fatalf("stalled job is %s (%q), want failed", got.Status, got.Error)
		}
		jobs := f.jobs(t)
		if len(jobs) != 1 || !jobs[0].Retried || jobs[0].Status != "running" || provider.count() != 2 {
			t.Fatalf("after the stall: %+v after %d runs, want one running automatic retry", jobs, provider.count())
		}
		retry := jobs[0]
		time.Sleep(10 * time.Minute)
		synctest.Wait()
		jobs = f.jobs(t)
		if len(jobs) != 1 || jobs[0].ID != retry.ID || jobs[0].Status != "failed" || provider.count() != 2 {
			t.Fatalf("after the retry stalled: %+v after %d runs, want it failed", jobs, provider.count())
		}
		if want := "Stopped: no progress for 10 min, again after an automatic retry."; jobs[0].Error != want {
			t.Fatalf("error %q, want %q", jobs[0].Error, want)
		}
	})
}

// Closing a stalled stream can't confirm Radiance stopped it, so the job says it was abandoned.
func TestStalledStreamIsAbandoned(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		provider := &staller{streamed: true}
		f := stallQueue(t, provider)
		time.Sleep(11 * time.Minute)
		synctest.Wait()
		if got := f.status(t, f.job.ID); got.Status != "failed" || got.Error != "Stalled and abandoned: no progress for 10 min." {
			t.Fatalf("stalled stream is %s (%q), want failed as abandoned", got.Status, got.Error)
		}
		if jobs := f.jobs(t); len(jobs) != 1 || !jobs[0].Retried || provider.count() != 2 {
			t.Fatalf("after the stall: %+v after %d runs, want one automatic retry", jobs, provider.count())
		}
	})
}

func TestProgressRestartsTheStallClock(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		provider := &staller{queued: 15 * time.Minute, steps: 3, step: 6 * time.Minute}
		f := stallQueue(t, provider)
		// Waiting upstream for 15 minutes and then advancing every 6 doesn't stall.
		time.Sleep(42 * time.Minute)
		synctest.Wait()
		if got := f.status(t, f.job.ID); got.Status != "running" || provider.count() != 1 {
			t.Fatalf("job is %s after %d runs, want it still running", got.Status, provider.count())
		}
		// The last progress was at 33 minutes.
		time.Sleep(2 * time.Minute)
		synctest.Wait()
		if got := f.status(t, f.job.ID); got.Status != "failed" || provider.count() != 2 {
			t.Fatalf("job is %s after %d runs, want it stopped and retried", got.Status, provider.count())
		}
	})
}

func TestCancelDuringAStallStopDoesNotRetry(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		provider := &staller{cancelled: make(chan struct{}), stopping: make(chan struct{})}
		f := stallQueue(t, provider)
		time.Sleep(10 * time.Minute)
		<-provider.stopping
		if _, err := f.q.Cancel(f.ctx, f.account.ID, f.job.ID); err != nil {
			t.Fatal(err)
		}
		close(provider.cancelled)
		synctest.Wait()
		if got := f.status(t, f.job.ID); got.Status != "cancelled" {
			t.Fatalf("job is %s (%q), want cancelled", got.Status, got.Error)
		}
		if jobs := f.jobs(t); len(jobs) != 1 || provider.count() != 1 {
			t.Fatalf("jobs %+v after %d runs, want no retry", jobs, provider.count())
		}
	})
}
