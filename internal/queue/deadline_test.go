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
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// hanger submits upstream and then never finishes; a held one's submit is never answered.
type hanger struct {
	held      bool
	cancelled atomic.Bool
}

func (h *hanger) Run(ctx context.Context, _ jobs.Job, reporter *queue.Reporter) error {
	if _, err := reporter.Submit(func(submit context.Context) (string, error) {
		if h.held {
			<-submit.Done()
			return "", submit.Err()
		}
		return "upstream", nil
	}); err != nil {
		return err
	}
	<-ctx.Done()
	return ctx.Err()
}

func (h *hanger) Cancel(context.Context, jobs.Job) error {
	h.cancelled.Store(true)
	return nil
}

func TestRunPastItsDeadlineIsStoppedAndFails(t *testing.T) {
	t.Parallel()
	for _, held := range []bool{false, true} {
		synctest.Test(t, func(t *testing.T) { deadlinePasses(t, held) })
	}
}

func deadlinePasses(t *testing.T, held bool) {
	t.Helper()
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
	provider := &hanger{held: held}
	q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": provider})
	defer func() {
		cancel()
		q.Wait()
		db.Close()
	}()
	account, err := db.Accounts.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	job, err := q.Admit(ctx, account, jobs.Job{Kind: "image", Model: "flux", Request: []byte(`{"prompt":"a gum tree"}`)})
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(59 * time.Minute)
	synctest.Wait()
	if got, _ := db.Jobs.Job(ctx, account.ID, job.ID); got.Status != "running" {
		t.Fatalf("job is %s before its deadline", got.Status)
	}
	time.Sleep(2 * time.Minute)
	synctest.Wait()
	got, err := db.Jobs.Job(ctx, account.ID, job.ID)
	if err != nil || got.Status != "failed" || got.Error != "The generator reported nothing on this run for 60 minutes" || provider.cancelled.Load() == held {
		t.Fatalf("job past its deadline: %+v %v, cancelled %v", got, err, provider.cancelled.Load())
	}
}

// waiter stays in Radiance's queue, reporting that it waits, until the test stops it.
type waiter struct{}

func (waiter) Run(ctx context.Context, _ jobs.Job, reporter *queue.Reporter) error {
	reporter.Submitted()
	ticker := time.NewTicker(10 * time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
			reporter.Waiting()
		}
	}
}

func (waiter) Cancel(context.Context, jobs.Job) error { return nil }

func TestRunWaitingInRadianceOutlivesItsDeadline(t *testing.T) {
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
		q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": waiter{}})
		defer func() {
			cancel()
			q.Wait()
			db.Close()
		}()
		account, err := db.Accounts.Account(ctx, "fixture", "Fixture")
		if err != nil {
			t.Fatal(err)
		}
		job, err := q.Admit(ctx, account, jobs.Job{Kind: "image", Model: "flux", Request: []byte(`{"prompt":"a gum tree"}`)})
		if err != nil {
			t.Fatal(err)
		}
		time.Sleep(3 * time.Hour)
		synctest.Wait()
		if got, _ := db.Jobs.Job(ctx, account.ID, job.ID); got.Status != "running" {
			t.Fatalf("a run Radiance still reports on is %s", got.Status)
		}
	})
}

// abandoned submits upstream, then fails as Studio gives up on it.
type abandoned struct{ cancelled atomic.Bool }

func (a *abandoned) Run(_ context.Context, _ jobs.Job, reporter *queue.Reporter) error {
	if _, err := reporter.Submit(func(context.Context) (string, error) { return "upstream", nil }); err != nil {
		return err
	}
	return errors.New("Radiance stopped answering about this video")
}

func (a *abandoned) Cancel(context.Context, jobs.Job) error {
	a.cancelled.Store(true)
	return nil
}

func TestFailedRunIsStoppedAtRadiance(t *testing.T) {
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
		provider := &abandoned{}
		q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"video": provider})
		defer func() {
			cancel()
			q.Wait()
			db.Close()
		}()
		account, err := db.Accounts.Account(ctx, "fixture", "Fixture")
		if err != nil {
			t.Fatal(err)
		}
		job, err := q.Admit(ctx, account, jobs.Job{Kind: "video", Model: "clip", Request: []byte(`{"prompt":"a gum tree"}`)})
		if err != nil {
			t.Fatal(err)
		}
		synctest.Wait()
		got, err := db.Jobs.Job(ctx, account.ID, job.ID)
		if err != nil || got.Status != "failed" || !provider.cancelled.Load() {
			t.Fatalf("failed run: %+v %v, cancelled %v", got, err, provider.cancelled.Load())
		}
	})
}
