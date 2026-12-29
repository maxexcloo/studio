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
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// refusing turns away each job on the model "picky" one at a time, as a request it can't take.
type refusing struct {
	mu   sync.Mutex
	runs map[string]int
}

func (r *refusing) Run(_ context.Context, job store.Job, _ *queue.Reporter) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.runs[job.Model]++
	return &radiance.HTTPError{Status: 400, Message: "num_inference_steps: must be 8 or less"}
}

func (*refusing) Cancel(context.Context, store.Job) error { return nil }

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
	account, err := db.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	run := func(n int) []store.Job {
		t.Helper()
		jobs := make([]store.Job, n)
		for i := range jobs {
			jobs[i] = store.Job{Kind: "image", Model: "picky", Request: []byte(`{"prompt":"a gum tree"}`)}
		}
		if err := q.AdmitBatch(ctx, account, jobs, nil); err != nil {
			t.Fatal(err)
		}
		return jobs
	}
	settled := func(queued, failed int) store.QueueState {
		t.Helper()
		var state store.QueueState
		for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
			if state, err = db.QueueState(ctx, account.ID); err != nil {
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
	if _, err := db.ArchiveFailed(ctx, account.ID, 0); err != nil {
		t.Fatal(err)
	}

	group := run(12)[0].GroupID
	var state store.QueueState
	for deadline := time.Now().Add(5 * time.Second); len(state.HeldModels) == 0; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("the run was not held: %+v", state)
		}
		if state, err = db.QueueState(ctx, account.ID); err != nil {
			t.Fatal(err)
		}
	}
	if held := state.HeldModels[0]; held.Group != group || held.Model != "picky" || held.Error != "This model doesn't take that step count" {
		t.Fatalf("held %+v", held)
	}
	q.Wait()
	if state, err = db.QueueState(ctx, account.ID); err != nil || state.Queued < 8 {
		t.Fatalf("most of the run should wait: %+v %v", state, err)
	}
	// With no other model to switch to, the waiting jobs stay.
	if _, err := q.RetryHeld(ctx, account, group, true); err == nil {
		t.Fatal("switched to no model")
	}
	if after, err := db.QueueState(ctx, account.ID); err != nil || after.Queued != state.Queued || len(after.HeldModels) != 1 {
		t.Fatalf("a refused switch changed the run: %+v %v", after, err)
	}
	outcomes, err := q.RetryHeld(ctx, account, group, false)
	if err != nil || len(outcomes) != state.Failed {
		t.Fatalf("retried %+v of %d failed: %v", outcomes, state.Failed, err)
	}
}

func TestAModelIsPausedAloneInItsRun(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	account, err := db.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	jobs := []store.Job{}
	for _, model := range []string{"first", "second"} {
		jobs = append(jobs, store.Job{AccountID: account.ID, Kind: "image", Model: model, Status: "queued", Provider: "radiance", Request: []byte(`{"prompt":"a gum tree"}`)})
	}
	jobs, err = db.CreateJobBatch(ctx, jobs, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	group := jobs[0].GroupID
	held := func(first, second bool) {
		t.Helper()
		for i, want := range []bool{first, second} {
			if got, err := db.JobHeld(ctx, jobs[i]); err != nil || got != want {
				t.Fatalf("%s held %v, want %v: %v", jobs[i].Model, got, want, err)
			}
		}
	}
	set := func(model string, paused bool) {
		t.Helper()
		if err := db.SetGroupModelPaused(ctx, account.ID, group, model, paused); err != nil {
			t.Fatal(err)
		}
	}
	set("first", true)
	held(true, false)
	// Trying a failing model again leaves one the person paused as it is.
	if err := db.ReleaseGroupModels(ctx, account.ID, group, ""); err != nil {
		t.Fatal(err)
	}
	held(true, false)
	set("first", false)
	held(false, false)
	// Resuming one model of a paused run leaves the others paused.
	if err := db.SetGroupPaused(ctx, account.ID, group, true); err != nil {
		t.Fatal(err)
	}
	set("second", false)
	held(true, false)
	if err := db.SetGroupPaused(ctx, account.ID, group, false); err != nil {
		t.Fatal(err)
	}
	held(false, false)
	if err := db.SetGroupModelPaused(ctx, account.ID, group, "third", true); err == nil {
		t.Fatal("paused a model the run doesn't use")
	}
}
