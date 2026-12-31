package queue

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// rewriter is an expand hook that holds each rewrite until the test lets it go, noting the prompts
// under way and the most there were at once.
type rewriter struct {
	mu      sync.Mutex
	writing map[string]int
	most    int
	begun   chan string
	finish  chan struct{}
}

func newRewriter() *rewriter {
	return &rewriter{writing: map[string]int{}, begun: make(chan string, 64), finish: make(chan struct{})}
}

func (r *rewriter) expand(ctx context.Context, _ accounts.Account, job *jobs.Job, params map[string]json.RawMessage) error {
	key := job.Model + string(params["prompt"])
	r.mu.Lock()
	r.writing[key]++
	total := 0
	for _, n := range r.writing {
		total += n
	}
	r.most = max(r.most, total)
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		r.writing[key]--
		r.mu.Unlock()
	}()
	r.begun <- key
	select {
	case <-r.finish:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (r *rewriter) began(t *testing.T) string {
	t.Helper()
	select {
	case key := <-r.begun:
		return key
	case <-time.After(10 * time.Second):
		t.Fatal("no rewrite began")
		return ""
	}
}

func (r *rewriter) quiet(t *testing.T) {
	t.Helper()
	select {
	case key := <-r.begun:
		t.Fatalf("the rewrite of %s began early", key)
	case <-time.After(50 * time.Millisecond):
	}
}

// batch admits one group's jobs for a model, a prompt each, whose prompts a text model adapts.
func (f affinityFixture) batch(model string, prompts ...string) []jobs.Job {
	f.t.Helper()
	batch := make([]jobs.Job, len(prompts))
	for i, prompt := range prompts {
		batch[i] = jobs.Job{Kind: "image", Model: model, Enhance: settings.EnhanceGuides, Request: fmt.Appendf(nil, `{"prompt":%q,"seed":%d}`, prompt, i)}
	}
	if err := f.q.AdmitBatch(f.t.Context(), f.account, batch, nil); err != nil {
		f.t.Fatal(err)
	}
	return batch
}

func (f affinityFixture) rewritesLeft() int {
	f.q.mu.Lock()
	defer f.q.mu.Unlock()
	return len(f.q.rewrites)
}

func (f affinityFixture) rewritesEnd() {
	f.t.Helper()
	for deadline := time.Now().Add(10 * time.Second); f.rewritesLeft() > 0; time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			f.t.Fatalf("%d runs' rewrites were left behind", f.rewritesLeft())
		}
	}
}

func TestARunsPromptsAreRewrittenSideBySide(t *testing.T) {
	f, r := newAffinityFixture(t), newRewriter()
	f.q.SetExpand(r.expand)
	f.batch("warm", "a gum tree", "a creek", "a ridge", "a weir")
	seen := map[string]bool{}
	for range 4 {
		seen[r.began(t)] = true
	}
	if len(seen) != 4 {
		t.Fatalf("rewrote %v together, want four prompts", seen)
	}
	close(r.finish)
	f.rewritesEnd()
}

func TestARunRewritesNoMoreAtOnceThanItsTextModelTakes(t *testing.T) {
	for _, limit := range []int{1, 2} {
		t.Run(fmt.Sprint(limit), func(t *testing.T) {
			f, r := newAffinityFixture(t), newRewriter()
			f.q.SetExpand(r.expand)
			f.q.SetRewriters(func(context.Context, accounts.Account) int { return limit })
			f.batch("warm", "a gum tree", "a creek", "a ridge", "a weir")
			for range limit {
				r.began(t)
			}
			r.quiet(t)
			for range 4 - limit {
				r.finish <- struct{}{}
				r.began(t)
			}
			close(r.finish)
			f.rewritesEnd()
			if r.most != limit {
				t.Errorf("%d rewrites ran at once, want %d", r.most, limit)
			}
		})
	}
}

// A copy waits for the first's rewrite, to reuse it, while other prompts go past it.
func TestCopiesAreRewrittenInTurn(t *testing.T) {
	f, r := newAffinityFixture(t), newRewriter()
	f.q.SetExpand(r.expand)
	f.batch("warm", "a gum tree", "a gum tree", "a gum tree", "a creek")
	if a, b := r.began(t), r.began(t); a == b {
		t.Fatalf("two copies of %s were rewritten together", a)
	}
	r.quiet(t)
	close(r.finish)
	for range 2 {
		if key := r.began(t); key != `warm"a gum tree"` {
			t.Errorf("rewrote %s, want the copies left", key)
		}
	}
	f.rewritesEnd()
}

// Jobs no text model writes for don't wait behind their run's that one does.
func TestPromptsSentAsWrittenPassTheRunsRewrites(t *testing.T) {
	f, r := newAffinityFixture(t), newRewriter()
	f.q.SetExpand(r.expand)
	f.q.SetRewriters(func(context.Context, accounts.Account) int { return 1 })
	batch := f.batch("cold", "a gum tree", "a creek")
	r.began(t)
	if _, err := f.q.Admit(t.Context(), f.account, jobs.Job{Kind: "image", Model: "warm", GroupID: batch[0].GroupID, Request: []byte(`{"prompt":"a weir"}`)}); err != nil {
		t.Fatal(err)
	}
	if key := r.began(t); key != `warm"a weir"` {
		t.Errorf("rewrote %s, want the prompt sent as written", key)
	}
	close(r.finish)
	f.rewritesEnd()
}

func TestAStoppedJobIsNotRewritten(t *testing.T) {
	f, r := newAffinityFixture(t), newRewriter()
	f.q.SetExpand(r.expand)
	f.q.SetRewriters(func(context.Context, accounts.Account) int { return 1 })
	jobs := f.batch("warm", "a gum tree", "a creek", "a ridge")
	r.began(t)
	if _, err := f.q.Cancel(t.Context(), f.account.ID, jobs[1].ID); err != nil {
		t.Fatal(err)
	}
	r.finish <- struct{}{}
	if key := r.began(t); key != `warm"a ridge"` {
		t.Errorf("rewrote %s after a stop, want the job after it", key)
	}
	close(r.finish)
	f.rewritesEnd()
}

// Cancelling a job ends its rewrite under way, alone or with its run, so it holds up no other's.
func TestCancellingAJobEndsItsRewrite(t *testing.T) {
	for name, cancel := range map[string]func(affinityFixture, jobs.Job) error{
		"alone": func(f affinityFixture, job jobs.Job) error {
			_, err := f.q.Cancel(f.t.Context(), f.account.ID, job.ID)
			return err
		},
		"together": func(f affinityFixture, job jobs.Job) error {
			_, err := f.q.cancelWaiting(f.account.ID, []jobs.Job{job})
			return err
		},
	} {
		t.Run(name, func(t *testing.T) {
			f, r := newAffinityFixture(t), newRewriter()
			f.q.SetExpand(r.expand)
			f.q.SetRewriters(func(context.Context, accounts.Account) int { return 1 })
			jobs := f.batch("warm", "a gum tree", "a creek")
			r.began(t)
			if err := cancel(f, jobs[0]); err != nil {
				t.Fatal(err)
			}
			// The test never lets the first go, so only its end can make room.
			if key := r.began(t); key != `warm"a creek"` {
				t.Errorf("rewrote %s after the cancelled job, want the next", key)
			}
			close(r.finish)
			f.rewritesEnd()
		})
	}
}

// Stopping Studio ends the rewrites under way and those waiting, leaving nothing behind.
func TestStoppingStudioEndsRewrites(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	f, r := newAffinityFixture(t), newRewriter()
	f.q.ctx = ctx
	f.q.SetExpand(r.expand)
	f.batch("warm", "a gum tree", "a gum tree", "a creek", "a ridge")
	for range 3 {
		r.began(t)
	}
	cancel()
	f.q.Wait()
	if left := f.rewritesLeft(); left != 0 {
		t.Errorf("%d runs' rewrites were left behind", left)
	}
}
