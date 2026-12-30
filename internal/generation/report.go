package generation

import (
	"cmp"
	"context"
	"math"
	"slices"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// Report is how jobs just queued stand.
type Report struct {
	Jobs []jobs.Job
	// Ahead is how many of the account's other jobs run before the last of them.
	Ahead int
	// ReadySeconds is how long until the last is ready, nil while that can't be told.
	ReadySeconds *float64
	Paused       bool
	// Links are the pages an MCP client's results show on, by their set's title, which need no
	// sign-in and reload until they finish; nil for anyone who has the gallery.
	Links map[string]string
}

// report says how long until the last of jobs is ready, counting the account's work ahead of them,
// and where their results show.
func (s Service) report(ctx context.Context, a accounts.Account, batch []jobs.Job) (*Report, error) {
	out := &Report{Jobs: slices.Clone(batch)}
	ours := map[int64]bool{}
	for _, job := range batch {
		ours[job.ID] = true
	}
	ahead, err := s.Store.Jobs.Ahead(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	// Waiting work runs in order, so what follows the last of these doesn't hold them up.
	last := -1
	for i, job := range ahead {
		if ours[job.ID] {
			last = i
		}
	}
	ahead = slices.DeleteFunc(ahead[:last+1], func(j jobs.Job) bool { return ours[j.ID] })
	out.Ahead = len(ahead)
	// The wait counts the work ahead whose time is known; the estimate needs each of these jobs'.
	wait, _, err := s.Store.Jobs.ExpectedTotal(ctx, a.ID, ahead)
	if err != nil {
		return nil, err
	}
	own, known, err := s.Store.Jobs.ExpectedTotal(ctx, a.ID, batch)
	if err != nil {
		return nil, err
	}
	if known {
		ready := math.Round(wait + own)
		out.ReadySeconds = &ready
	}
	state, err := s.Store.Jobs.QueueState(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	stopped := s.Queue.Paused()
	out.Paused = state.Paused || state.Held || slices.ContainsFunc(batch, func(j jobs.Job) bool {
		return slices.Contains(state.HeldGroups, j.GroupID) || slices.ContainsFunc(stopped, func(p queue.PausedModel) bool { return p.Model == j.Model })
	})
	if jobrequest.From(ctx).Kind == "mcp" && s.On("shares") {
		// Each group has its own page, named by its set's title where there are several.
		out.Links = map[string]string{}
		for _, job := range batch {
			if _, done := out.Links[job.SetTitle]; !done {
				if out.Links[job.SetTitle], err = s.Shares().Run(ctx, a.ID, cmp.Or(job.GroupID, job.ID)); err != nil {
					return nil, err
				}
			}
		}
	}
	return out, nil
}
