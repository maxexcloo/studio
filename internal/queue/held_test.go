package queue_test

import (
	"context"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// refusing turns away each job on the model "picky" one at a time, as a request it can't take.
type refusing struct {
	mu   sync.Mutex
	runs map[string]int
}

func (r *refusing) Run(_ context.Context, job jobs.Job, _ *queue.Reporter) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.runs[job.Model]++
	return &radiance.HTTPError{Status: 400, Message: "num_inference_steps: must be 8 or less"}
}

func (*refusing) Cancel(context.Context, jobs.Job) error { return nil }

func TestALargeRunHoldsAModelThatRefusesItsFirstJobs(t *testing.T) {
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
	provider := &refusing{runs: map[string]int{}}
	q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": provider})
	t.Cleanup(func() {
		cancel()
		q.Wait()
		db.Close()
	})
	account, err := db.Accounts.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	run := func(n int) []jobs.Job {
		t.Helper()
		batch := make([]jobs.Job, n)
		for i := range batch {
			batch[i] = jobs.Job{Kind: "image", Model: "picky", Request: []byte(`{"prompt":"a gum tree"}`)}
		}
		if err := q.AdmitBatch(ctx, account, batch, nil); err != nil {
			t.Fatal(err)
		}
		return batch
	}
	settled := func(queued, failed int) jobs.QueueState {
		t.Helper()
		var state jobs.QueueState
		for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
			if state, err = db.Jobs.QueueState(ctx, account.ID); err != nil {
				t.Fatal(err)
			}
			if state.Queued == queued && state.Failed == failed && state.Running == 0 {
				return state
			}
		}
		t.Fatalf("want %d queued and %d failed: %+v", queued, failed, state)
		return state
	}
	run(9)
	settled(0, 9)
	if _, err := db.Jobs.ArchiveFailed(ctx, account.ID, 0); err != nil {
		t.Fatal(err)
	}

	group := run(12)[0].GroupID
	var state jobs.QueueState
	for deadline := time.Now().Add(5 * time.Second); len(state.HeldModels) == 0; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("the run was not held: %+v", state)
		}
		if state, err = db.Jobs.QueueState(ctx, account.ID); err != nil {
			t.Fatal(err)
		}
	}
	if held := state.HeldModels[0]; held.Group != group || held.Model != "picky" || held.Error != "This model doesn't take that step count" {
		t.Fatalf("held %+v", held)
	}
	q.Wait()
	if state, err = db.Jobs.QueueState(ctx, account.ID); err != nil || state.Queued < 8 {
		t.Fatalf("most of the run should wait: %+v %v", state, err)
	}
	// With no other model to switch to, the waiting jobs stay.
	if _, err := q.RetryHeld(ctx, account, group, true); err == nil {
		t.Fatal("switched to no model")
	}
	if after, err := db.Jobs.QueueState(ctx, account.ID); err != nil || after.Queued != state.Queued || len(after.HeldModels) != 1 {
		t.Fatalf("a refused switch changed the run: %+v %v", after, err)
	}
	outcomes, err := q.RetryHeld(ctx, account, group, false)
	if err != nil || len(outcomes) != state.Failed {
		t.Fatalf("retried %+v of %d failed: %v", outcomes, state.Failed, err)
	}
}
