package queue

import (
	"context"
	"fmt"
	"testing"

	"github.com/maxexcloo/studio/internal/queue/rewrites/rewritestest"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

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

func TestAStoppedJobIsNotRewritten(t *testing.T) {
	f, r := newAffinityFixture(t), rewritestest.New()
	f.q.SetExpand(r.Rewrite)
	f.q.SetRewriters(func(context.Context, accounts.Account) int { return 1 })
	jobs := f.batch("warm", "a gum tree", "a creek", "a ridge")
	r.Began(t)
	if _, err := f.q.Cancel(t.Context(), f.account.ID, jobs[1].ID); err != nil {
		t.Fatal(err)
	}
	r.Finish <- struct{}{}
	if key := r.Began(t); key != `warm"a ridge"` {
		t.Errorf("rewrote %s after a stop, want the job after it", key)
	}
	close(r.Finish)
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
			f, r := newAffinityFixture(t), rewritestest.New()
			f.q.SetExpand(r.Rewrite)
			f.q.SetRewriters(func(context.Context, accounts.Account) int { return 1 })
			jobs := f.batch("warm", "a gum tree", "a creek")
			r.Began(t)
			if err := cancel(f, jobs[0]); err != nil {
				t.Fatal(err)
			}
			// The test never lets the first go, so only its end can make room.
			if key := r.Began(t); key != `warm"a creek"` {
				t.Errorf("rewrote %s after the cancelled job, want the next", key)
			}
			close(r.Finish)
		})
	}
}

// A job that leaves Radiance as its request is rewritten starts with a rewrite of its own, and keeps nothing of
// the first, which would be stale were it to wait for Radiance again.
func TestAJobThatLeavesRadianceDropsItsRewrite(t *testing.T) {
	f, r := newAffinityFixture(t), rewritestest.New()
	f.q.SetExpand(r.Rewrite)
	job := f.batch("warm", "a gum tree")[0]
	r.Began(t)
	job.Provider = provenance.ProviderCloud
	f.q.providers[job.Route()] = f.provider
	f.q.creating.Lock()
	active, h := f.q.launch(job)
	f.q.creating.Unlock()
	if active == nil {
		t.Fatalf("the job waits: %+v", h)
	}
	if active.rewritten != nil {
		t.Errorf("it runs with its first rewrite, which ended %v", active.rewritten.Err)
	}
	if s, ok := f.q.rewriter.State(job.ID); ok {
		t.Errorf("its first rewrite was kept: %+v", s)
	}
}
