package rewrites

import (
	"context"
	"fmt"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/queue/rewrites/rewritestest"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// fixture is a Rewriter without a queue, whose rewrites the test holds.
type fixture struct {
	*Rewriter
	t       *testing.T
	account int64
	stop    func()
	going   *sync.WaitGroup
}

func newFixture(t *testing.T, held *rewritestest.Held) fixture {
	t.Helper()
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	account, err := db.Accounts.Account(t.Context(), "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(t.Context())
	going := &sync.WaitGroup{}
	r := New(ctx, db.Accounts, jobrequest.NewFitter(db, nil), Hooks{Go: going.Go, Warm: func(jobs.Job) {}, Changed: func() {},
		HoldReason: func(string) func(context.Context) (string, string) { return nil }})
	r.Rewrite = held.Rewrite
	t.Cleanup(func() {
		stop()
		going.Wait()
		db.Close()
	})
	return fixture{r, t, account.ID, stop, going}
}

// ahead rewrites one run's jobs for a model, a prompt each, whose prompts a text model adapts.
func (f fixture) ahead(model string, prompts ...string) []jobs.Job {
	f.t.Helper()
	batch := make([]jobs.Job, len(prompts))
	for i, prompt := range prompts {
		batch[i] = jobs.Job{ID: int64(i + 1), GroupID: 1, AccountID: f.account, Kind: "image", Model: model, Enhance: settings.EnhanceGuides, Request: fmt.Appendf(nil, `{"prompt":%q,"seed":%d}`, prompt, i)}
		if !f.Ahead(batch[i]) {
			f.t.Fatalf("job %d wasn't begun", i+1)
		}
	}
	return batch
}

func (f fixture) rewritesLeft() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.queues)
}

func (f fixture) rewritesEnd() {
	f.t.Helper()
	for deadline := time.Now().Add(10 * time.Second); f.rewritesLeft() > 0; time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			f.t.Fatalf("%d runs' rewrites were left behind", f.rewritesLeft())
		}
	}
}

func TestARunsPromptsAreRewrittenSideBySide(t *testing.T) {
	r := rewritestest.New()
	f := newFixture(t, r)
	f.ahead("warm", "a gum tree", "a creek", "a ridge", "a weir")
	seen := map[string]bool{}
	for range 4 {
		seen[r.Began(t)] = true
	}
	if len(seen) != 4 {
		t.Fatalf("rewrote %v together, want four prompts", seen)
	}
	close(r.Finish)
	f.rewritesEnd()
}

func TestARunRewritesNoMoreAtOnceThanItsTextModelTakes(t *testing.T) {
	for _, limit := range []int{1, 2} {
		t.Run(fmt.Sprint(limit), func(t *testing.T) {
			r := rewritestest.New()
			f := newFixture(t, r)
			f.Limit = func(context.Context, accounts.Account) int { return limit }
			f.ahead("warm", "a gum tree", "a creek", "a ridge", "a weir")
			for range limit {
				r.Began(t)
			}
			r.Quiet(t)
			for range 4 - limit {
				r.Finish <- struct{}{}
				r.Began(t)
			}
			close(r.Finish)
			f.rewritesEnd()
			if r.Most() != limit {
				t.Errorf("%d rewrites ran at once, want %d", r.Most(), limit)
			}
		})
	}
}

// A copy waits for the first's rewrite, to reuse it, while other prompts go past it.
func TestCopiesAreRewrittenInTurn(t *testing.T) {
	r := rewritestest.New()
	f := newFixture(t, r)
	f.ahead("warm", "a gum tree", "a gum tree", "a gum tree", "a creek")
	if a, b := r.Began(t), r.Began(t); a == b {
		t.Fatalf("two copies of %s were rewritten together", a)
	}
	r.Quiet(t)
	close(r.Finish)
	for range 2 {
		if key := r.Began(t); key != `warm"a gum tree"` {
			t.Errorf("rewrote %s, want the copies left", key)
		}
	}
	f.rewritesEnd()
}

// Jobs no text model writes for don't wait behind their run's that one does.
func TestPromptsSentAsWrittenPassTheRunsRewrites(t *testing.T) {
	r := rewritestest.New()
	f := newFixture(t, r)
	f.Limit = func(context.Context, accounts.Account) int { return 1 }
	batch := f.ahead("cold", "a gum tree", "a creek")
	r.Began(t)
	f.Ahead(jobs.Job{ID: 9, AccountID: f.account, Kind: "image", Model: "warm", GroupID: batch[0].GroupID, Request: []byte(`{"prompt":"a weir"}`)})
	if key := r.Began(t); key != `warm"a weir"` {
		t.Errorf("rewrote %s, want the prompt sent as written", key)
	}
	close(r.Finish)
	f.rewritesEnd()
}

// Dropping a job ends its rewrite, under way or yet to start, so it holds up no other's and nothing is left of it.
func TestADroppedJobIsNotRewritten(t *testing.T) {
	r := rewritestest.New()
	f := newFixture(t, r)
	f.Limit = func(context.Context, accounts.Account) int { return 1 }
	batch := f.ahead("warm", "a gum tree", "a creek", "a ridge")
	r.Began(t)
	f.Drop(batch[1].ID)
	f.Drop(batch[0].ID)
	// The test never lets the first go, so only its end can make room.
	if key := r.Began(t); key != `warm"a ridge"` {
		t.Errorf("rewrote %s after two were dropped, want the job after them", key)
	}
	close(r.Finish)
	f.rewritesEnd()
	for i, want := range []bool{false, false, true} {
		if _, ok := f.State(batch[i].ID); ok != want {
			t.Errorf("job %d has a rewrite: %v, want %v", i+1, ok, want)
		}
	}
}

// A job is rewritten once, however often it is asked for, and its rewrite handed over once, when it is done.
func TestARewriteIsTakenOnce(t *testing.T) {
	r := rewritestest.New()
	f := newFixture(t, r)
	job := f.ahead("warm", "a gum tree")[0]
	r.Began(t)
	if f.Ahead(job) || !f.Rewriting(job.ID) {
		t.Error("a job under way was begun again, or isn't said to be under way")
	}
	close(r.Finish)
	f.rewritesEnd()
	if got, ok := f.Take(job.ID); !ok || got.Err != nil || got.Job.ID != job.ID || got.Trace == nil {
		t.Errorf("took %+v, %v", got, ok)
	}
	if _, ok := f.Take(job.ID); ok {
		t.Error("a rewrite was handed over twice")
	}
}

// A job that starts while its request is still being rewritten runs without that rewrite, which ends.
func TestTakingARewriteUnderWayDropsIt(t *testing.T) {
	r := rewritestest.New()
	f := newFixture(t, r)
	job := f.ahead("warm", "a gum tree")[0]
	r.Began(t)
	if _, ok := f.Take(job.ID); ok {
		t.Error("a rewrite was handed over before it was done")
	}
	// The test never lets it go, so only being dropped ends it.
	f.rewritesEnd()
	if _, ok := f.State(job.ID); ok {
		t.Error("the rewrite was kept")
	}
}

// A rewrite that ends because its job was taken is no finished one, however soon it does, so the job isn't handed
// its error.
func TestTakingARewriteThatEndsAtOnceDropsIt(t *testing.T) {
	r := rewritestest.New()
	f := newFixture(t, r)
	job := f.ahead("warm", "a gum tree")[0]
	r.Began(t)
	f.mu.Lock()
	e := f.rewrites[job.ID]
	cancel := e.cancel
	e.cancel = func() { cancel(); <-e.done }
	f.mu.Unlock()
	if taken, ok := f.Take(job.ID); ok {
		t.Errorf("a cancelled rewrite was handed over, which ended %v", taken.Err)
	}
	f.rewritesEnd()
}

// Stopping Studio ends the rewrites under way and those waiting, leaving nothing behind.
func TestStoppingStudioEndsRewrites(t *testing.T) {
	r := rewritestest.New()
	f := newFixture(t, r)
	f.ahead("warm", "a gum tree", "a gum tree", "a creek", "a ridge")
	for range 3 {
		r.Began(t)
	}
	f.stop()
	f.going.Wait()
	if left := f.rewritesLeft(); left != 0 {
		t.Errorf("%d runs' rewrites were left behind", left)
	}
}
