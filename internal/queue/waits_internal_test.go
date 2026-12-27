package queue

import (
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

// longQueue is 500 jobs waiting across two models. Its change puts a run on a model in flight, so
// every job's reason changes, and events counts what the web hears of it.
func longQueue(f affinityFixture) (change func(model string), events *atomic.Int64) {
	t := f.t
	jobs := make([]store.Job, 500)
	for i := range jobs {
		jobs[i] = store.Job{AccountID: f.account.ID, Kind: "image", Model: []string{"cold", "cool"}[i%2], Request: []byte(`{"prompt":"a gum tree"}`)}
	}
	if _, err := f.q.db.CreateJobBatch(t.Context(), jobs, nil, nil); err != nil {
		t.Fatal(err)
	}
	events = &atomic.Int64{}
	for _, kind := range []string{store.JobProgress.Name(), store.QueueMoved.Name()} {
		f.q.hub.Observe(kind, func(int64, any) { events.Add(1) })
	}
	return func(model string) {
		f.q.mu.Lock()
		f.q.active[-1] = &run{paced: true, own: true, model: model}
		f.q.mu.Unlock()
		if err := f.q.releaseJobs(t.Context(), 0, f.q.db.ReleasableAll); err != nil {
			t.Fatal(err)
		}
	}, events
}

// A reason that changes for a long queue is a handful of writes, each one event, as an open stream
// holds only 128.
func TestAReasonChangesForALongQueueAtOnce(t *testing.T) {
	f := newAffinityFixture(t)
	change, events := longQueue(f)
	change("cold")
	events.Store(0)
	lines := map[int64]int{}
	f.q.hub.Observe(store.QueueMoved.Name(), func(_ int64, jobs any) {
		for _, job := range jobs.([]store.Job) {
			lines[job.ID] = job.Line
		}
	})
	change("cool")
	if got := events.Load(); got > 3 {
		t.Errorf("one reason change sent %d events", got)
	}
	waiting, err := f.q.db.Waiting(t.Context(), f.account.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, job := range waiting {
		if job.Waiting != "Waiting for Cool to finish" || lines[job.ID] != job.Line {
			t.Fatalf("job %d shows %q at %d in line, want %d", job.ID, job.Waiting, lines[job.ID], job.Line)
		}
	}
}

func BenchmarkReasonChange(b *testing.B) {
	change, events := longQueue(newAffinityFixture(b))
	change("cold")
	events.Store(0)
	for i := 0; b.Loop(); i++ {
		change([]string{"cool", "cold"}[i%2])
	}
	b.StopTimer()
	b.ReportMetric(float64(events.Load())/float64(b.N), "events/op")
}
