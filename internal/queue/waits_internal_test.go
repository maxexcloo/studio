package queue

import (
	"database/sql"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// longQueue is 500 jobs waiting across two models. Its change puts a run on a model in flight, so
// every job's reason changes, and events counts what the web hears of it.
func longQueue(f affinityFixture) (change func(model string), events *atomic.Int64) {
	t := f.t
	batch := make([]jobs.Job, 500)
	for i := range batch {
		batch[i] = jobs.Job{AccountID: f.account.ID, Kind: "image", Model: []string{"cold", "cool"}[i%2], Request: []byte(`{"prompt":"a gum tree"}`)}
	}
	if _, err := f.q.db.Jobs.CreateJobBatch(t.Context(), batch, nil, nil); err != nil {
		t.Fatal(err)
	}
	events = &atomic.Int64{}
	for _, kind := range []string{jobs.JobProgress.Name(), jobs.QueueMoved.Name()} {
		f.q.hub.Observe(kind, func(int64, any) { events.Add(1) })
	}
	return func(model string) {
		f.q.mu.Lock()
		f.q.active[-1] = &run{paced: true, own: true, model: model}
		f.q.mu.Unlock()
		if err := f.q.releaseJobs(t.Context(), 0, f.q.db.Jobs.ReleasableAll); err != nil {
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
	f.q.hub.Observe(jobs.QueueMoved.Name(), func(_ int64, batch any) {
		for _, job := range batch.([]jobs.Job) {
			lines[job.ID] = job.Line
		}
	})
	change("cool")
	if got := events.Load(); got > 3 {
		t.Errorf("one reason change sent %d events", got)
	}
	waiting, err := f.q.db.Jobs.Waiting(t.Context(), f.account.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, job := range waiting {
		if job.Waiting != "Waiting for Cool to finish" || lines[job.ID] != job.Line {
			t.Fatalf("job %d shows %q at %d in line, want %d", job.ID, job.Waiting, lines[job.ID], job.Line)
		}
	}
}

// A pass over a long line of upscales, as of any work without a run per model, tries its first job
// and shows the rest what that one waits for, rather than reading and writing each.
func TestAReleasePassTriesALongLineOfUpscalesOnce(t *testing.T) {
	f := newAffinityFixture(t)
	f.q.providers["upscale"] = f.provider
	batch := make([]jobs.Job, 100)
	for i := range batch {
		batch[i] = jobs.Job{AccountID: f.account.ID, Kind: "upscale", Model: "up", Request: []byte(`{}`)}
	}
	if _, err := f.q.db.Jobs.CreateJobBatch(t.Context(), batch, nil, nil); err != nil {
		t.Fatal(err)
	}
	f.q.LimitRuns(RunLimits{Upscale: 1})
	f.q.mu.Lock()
	f.q.active[-1] = &run{route: "upscale", model: "up"}
	f.q.mu.Unlock()
	var events atomic.Int64
	f.q.hub.Observe(jobs.QueueMoved.Name(), func(int64, any) { events.Add(1) })
	if _, err := f.q.release(t.Context(), f.account.ID); err != nil {
		t.Fatal(err)
	}
	if got := events.Load(); got > 2 {
		t.Errorf("the pass wrote why jobs wait %d times", got)
	}
	waiting, err := f.q.db.Jobs.Waiting(t.Context(), f.account.ID)
	if err != nil || len(waiting) != len(batch) {
		t.Fatalf("%d jobs wait: %v", len(waiting), err)
	}
	for _, job := range waiting {
		if job.Waiting != WaitingForWork {
			t.Fatalf("job %d shows %q", job.ID, job.Waiting)
		}
	}
}

// How long the run ahead has left is sent as it changes, but only the reason is written.
func TestTimeLeftStaysOutOfTheDatabase(t *testing.T) {
	f := newAffinityFixture(t)
	f.admit("warm", "")
	running := f.next()
	job := f.admit("cold", "")
	var shown atomic.Value
	f.q.hub.Observe(jobs.QueueMoved.Name(), func(_ int64, batch any) {
		for _, moved := range batch.([]jobs.Job) {
			if moved.ID == job.ID {
				shown.Store(moved.Waiting)
			}
		}
	})
	var updated int64
	for i, c := range []struct {
		progress int
		want     string
	}{{40, "Waiting for Warm to finish, about 3 min"}, {80, "Waiting for Warm to finish, under a minute"}} {
		r := f.q.activeRun(running)
		r.mu.Lock()
		r.sent, r.job.Progress = time.Now().Add(-2*time.Minute), c.progress
		r.mu.Unlock()
		f.q.releaseNext()
		if got := shown.Load(); got != c.want {
			t.Fatalf("at %d%% the job was sent %q, want %q", c.progress, got, c.want)
		}
		kept, err := f.q.db.Jobs.Job(t.Context(), f.account.ID, job.ID)
		if err != nil || kept.Waiting != "Waiting for Warm to finish" || i > 0 && kept.UpdatedAt != updated {
			t.Fatalf("the database keeps %q, updated at %d after %d: %v", kept.Waiting, kept.UpdatedAt, updated, err)
		}
		updated = kept.UpdatedAt
		listed := []jobs.Job{kept}
		if f.q.Annotate(t.Context(), listed); listed[0].Waiting != c.want {
			t.Fatalf("listed as %q, want %q", listed[0].Waiting, c.want)
		}
	}
}

// A waiting job names the model it waits for only to an account that may use it, whether the job was
// tried or passed by, and with nothing of how long that model has left.
func TestAWaitingJobNamesOnlyAModelItsAccountMayUse(t *testing.T) {
	f := newAffinityFixture(t)
	other, err := f.q.db.Accounts.Account(t.Context(), "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	if err := f.q.db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), `INSERT INTO account_groups(id,name,all_models,models,features) VALUES (99,'Cold',0,'["cold"]','{}')`)
		if err == nil {
			_, err = tx.ExecContext(t.Context(), "UPDATE accounts SET group_id=99 WHERE id=?", other.ID)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if other, err = f.q.db.Accounts.EnabledAccount(t.Context(), other.ID); err != nil {
		t.Fatal(err)
	}
	f.admit("warm", "")
	r := f.q.activeRun(f.next())
	r.mu.Lock()
	r.sent, r.job.Progress = time.Now().Add(-2*time.Minute), 40
	r.mu.Unlock()
	for _, account := range []accounts.Account{other, f.account, other, f.account} {
		f.account = account
		f.admit("cold", "")
	}
	shows := func(when, theirs, others string) {
		t.Helper()
		for _, account := range []accounts.Account{f.account, other} {
			want := theirs
			if account.ID == other.ID {
				want = others
			}
			jobs, err := f.q.db.Jobs.Waiting(t.Context(), account.ID)
			if err != nil || len(jobs) != 2 {
				t.Fatalf("%s, %d jobs wait: %v", when, len(jobs), err)
			}
			f.q.Annotate(t.Context(), jobs)
			for _, job := range jobs {
				if got, _, _ := strings.Cut(job.Waiting, ", about"); got != want || want == WaitingForWork && job.Waiting != want {
					t.Errorf("%s, %s's job shows %q, want %q", when, account.Name, job.Waiting, want)
				}
			}
		}
	}
	shows("as each was added", "Waiting for Warm to finish", WaitingForWork)
	f.q.releaseNext()
	shows("after a pass", "Waiting for Warm to finish", WaitingForWork)
	setAffinityLimit(t, f.q, 0)
	f.q.mu.Lock()
	f.q.deferred[-1] = deferral{time.Now().Add(-time.Hour), true, slot{account: f.account.ID}, "cool"}
	f.q.active[-1] = &run{paced: true, own: true, model: "cool"}
	f.q.mu.Unlock()
	f.q.releaseNext()
	shows("as an overdue load goes first", "Waiting for Cool to load", WaitingForWork)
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
