package queue

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/queue/rewrites/rewritestest"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// A pass over jobs whose prompts are still being rewritten shows them all as preparing in one write
// and one event, and reads nothing for those already known to be.
func TestAPassShowsPreparingJobsTogether(t *testing.T) {
	f := newAffinityFixture(t)
	r := rewritestest.New()
	defer close(r.Finish)
	f.q.SetExpand(r.Rewrite, nil)
	batch := make([]jobs.Job, 60)
	for i := range batch {
		batch[i] = jobs.Job{AccountID: f.account.ID, Kind: "image", Model: "warm", Request: []byte(`{"prompt":"a gum tree"}`)}
	}
	if _, err := f.q.db.Jobs.CreateJobBatch(t.Context(), batch, nil, nil); err != nil {
		t.Fatal(err)
	}
	var events atomic.Int64
	jobs.QueueMoved.Observe(f.q.hub, func(int64, []jobs.Job) { events.Add(1) })
	f.q.releaseNext()
	if got := events.Load(); got != 1 {
		t.Errorf("one pass sent %d events", got)
	}
	waiting, err := f.q.db.Jobs.Waiting(t.Context(), f.account.ID)
	if err != nil || len(waiting) != len(batch) {
		t.Fatalf("%d jobs wait: %v", len(waiting), err)
	}
	for _, job := range waiting {
		if job.Waiting != PreparingPrompt {
			t.Fatalf("job %d shows %q", job.ID, job.Waiting)
		}
	}
	f.q.releaseNext()
	if got := events.Load(); got != 1 {
		t.Errorf("a pass that changed nothing sent %d events", got-1)
	}
}

// Whatever frees a model while a pass runs is left to one pass after it.
func TestReleasesDuringAPassShareTheNext(t *testing.T) {
	f := newAffinityFixture(t)
	f.q.releasing.Lock()
	done := make(chan struct{}, 50)
	for range cap(done) {
		go func() {
			f.q.releaseNext()
			done <- struct{}{}
		}()
	}
	// All but the one that will make the pass return without waiting for it.
	for range cap(done) - 1 {
		select {
		case <-done:
		case <-time.After(10 * time.Second):
			t.Fatal("a release waited for its own pass")
		}
	}
	job := f.admitWaiting("warm")
	f.q.releasing.Unlock()
	<-done
	if got := f.next(); got != job.ID {
		t.Fatalf("the shared pass started job %d, want %d", got, job.ID)
	}
}

// admitWaiting saves a job without starting it.
func (f affinityFixture) admitWaiting(model string) jobs.Job {
	f.t.Helper()
	jobs, err := f.q.db.Jobs.CreateJobBatch(f.t.Context(), []jobs.Job{{AccountID: f.account.ID, Kind: "image", Model: model, Request: []byte(`{"prompt":"a gum tree"}`)}}, nil, nil)
	if err != nil {
		f.t.Fatal(err)
	}
	return jobs[0]
}

// Stopping a long queue is one write, which screens hear of in fewer events than a stream holds and
// observers hear of job by job.
func TestCancellingALongQueueIsOneWrite(t *testing.T) {
	f := newAffinityFixture(t)
	f.admit("warm", "")
	f.next()
	batch := make([]jobs.Job, 300)
	for i := range batch {
		batch[i] = jobs.Job{AccountID: f.account.ID, Kind: "image", Model: "cold", Origin: "chat", OriginRef: []string{"a", "b"}[i%2], Request: []byte(`{"prompt":"a gum tree"}`)}
	}
	if _, err := f.q.db.Jobs.CreateJobBatch(t.Context(), batch, nil, nil); err != nil {
		t.Fatal(err)
	}
	var told atomic.Int64
	jobs.JobCancelled.Observe(f.q.hub, func(int64, jobs.Job) { told.Add(1) })
	_, _, live, done, leave := f.q.hub.Subscribe(f.account.ID, "tab", "")
	defer leave()
	cancelled, err := f.q.CancelWaiting(context.Background(), f.account.ID)
	if err != nil || len(cancelled) != len(batch) {
		t.Fatalf("cancelled %d: %v", len(cancelled), err)
	}
	for _, job := range cancelled {
		if job.Status != "cancelled" || job.Waiting != "" || job.Line != 0 {
			t.Fatalf("answered with %+v", job)
		}
	}
	kinds := map[string]int{}
	for len(live) > 0 {
		kinds[(<-live).Type]++
	}
	select {
	case <-done:
		t.Error("the events overflowed the stream")
	default:
	}
	if kinds["queue.moved"] != 1 || kinds["job.cancelled"] != 2 || told.Load() != int64(len(batch)) {
		t.Errorf("screens heard %v and observers %d", kinds, told.Load())
	}
	if waiting, err := f.q.db.Jobs.Waiting(t.Context(), f.account.ID); err != nil || len(waiting) != 0 {
		t.Errorf("%d jobs still wait: %v", len(waiting), err)
	}
}
