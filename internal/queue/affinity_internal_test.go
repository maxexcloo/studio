package queue

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/store"
)

// residentHeld runs each job until the test finishes it, on a Radiance where only "warm" is resident.
type residentHeld struct {
	started chan store.Job
	finish  chan struct{}
}

func (h residentHeld) Run(ctx context.Context, job store.Job, reporter *Reporter) error {
	reporter.Submitted()
	h.started <- job
	select {
	case <-h.finish:
	case <-ctx.Done():
	}
	return errors.New("finished")
}

func (residentHeld) Cancel(context.Context, store.Job) error { return nil }

func (residentHeld) resident(context.Context) (map[string]bool, error) {
	return map[string]bool{"warm": true}, nil
}

func TestResidentModelsGoFirstUntilALoadHasWaitedItsTurn(t *testing.T) {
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
	provider := residentHeld{started: make(chan store.Job, 8), finish: make(chan struct{})}
	q := New(ctx, db, files, hub, map[string]Provider{"image": provider})
	t.Cleanup(func() {
		cancel()
		q.Wait()
		db.Close()
	})
	account, err := db.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	admit := func(model string) store.Job {
		job, err := q.Admit(ctx, account, store.Job{Kind: "image", Model: model, Request: []byte(`{"prompt":"a gum tree"}`)})
		if err != nil {
			t.Fatal(err)
		}
		return job
	}
	next := func() int64 {
		select {
		case job := <-provider.started:
			return job.ID
		case <-time.After(10 * time.Second):
			t.Fatal("no job started")
			return 0
		}
	}
	idle := func() {
		select {
		case job := <-provider.started:
			t.Fatalf("job %d started early", job.ID)
		case <-time.After(50 * time.Millisecond):
		}
	}
	q.readResident(ctx, []store.Job{{Kind: "image"}})

	if first := admit("warm"); next() != first.ID {
		t.Fatal("the first job should start at once")
	}
	cold := admit("cold")
	warm := admit("warm")
	idle()
	provider.finish <- struct{}{}
	if got := next(); got != warm.ID {
		t.Fatalf("job %d started, want the resident model's %d before the load", got, warm.ID)
	}
	idle()

	// Once the load has waited its turn it goes ahead of the resident model's later work.
	q.mu.Lock()
	affinityLimit = 10 * time.Millisecond
	q.mu.Unlock()
	t.Cleanup(func() {
		q.mu.Lock()
		affinityLimit = 5 * time.Minute
		q.mu.Unlock()
	})
	time.Sleep(20 * time.Millisecond)
	later := admit("warm")
	provider.finish <- struct{}{}
	if got := next(); got != cold.ID {
		t.Fatalf("job %d started, want the load %d that waited its turn", got, cold.ID)
	}
	if got := next(); got != later.ID {
		t.Fatalf("job %d started, want the resident model's %d beside the load", got, later.ID)
	}
}
