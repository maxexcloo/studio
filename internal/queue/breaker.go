package queue

import (
	"context"
	"errors"
	"log/slog"
	"maps"
	"net/http"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

// PausedAfterFailures is why a job waits while its model is paused after repeated failures.
const PausedAfterFailures = "Paused After Repeated Failures"

// Breaker pauses a model's waiting work for everyone once After of its runs in a row failed, for
// For; an After of 0 never pauses.
type Breaker struct {
	After int
	For   time.Duration
}

// PausedModel is a model whose work waits after repeated failures, or a pool's member whose work goes
// to the others, until Until in Unix milliseconds.
type PausedModel struct {
	Model    string `json:"model"`
	Failures int    `json:"failures"`
	Until    int64  `json:"until"`
}

// PausedModels is what administrators hear when a model is paused or resumed; Tripped names the
// model just paused, as people read it.
type PausedModels struct {
	Models  []PausedModel `json:"models"`
	Tripped string        `json:"tripped,omitempty"`
}

// ModelsPaused tells administrators which models are paused.
var ModelsPaused = events.Of[PausedModels]("models.paused")

// SetBreaker sets after how many failures in a row, and for how long, a model's work pauses.
func (q *Queue) SetBreaker(b Breaker) {
	q.mu.Lock()
	q.breaker = b
	q.mu.Unlock()
}

// Paused lists the models whose work waits after repeated failures, A–Z.
func (q *Queue) Paused() []PausedModel {
	q.mu.Lock()
	defer q.mu.Unlock()
	out := []PausedModel{}
	for _, model := range slices.Sorted(maps.Keys(q.paused)) {
		out = append(out, PausedModel{Model: model, Failures: q.streaks[model], Until: q.paused[model].UnixMilli()})
	}
	return out
}

// ResumeModel ends the pause of a model, and of a pool's members, and starts its waiting work.
func (q *Queue) ResumeModel(ctx context.Context, model string) error {
	q.mu.Lock()
	_, ok := q.paused[model]
	q.forgetFailures(model)
	if q.view != nil {
		for _, member := range q.view.cards[model].Pool {
			_, paused := q.paused[member]
			ok = ok || paused
			q.forgetFailures(member)
		}
	}
	q.mu.Unlock()
	if !ok {
		return nil
	}
	q.announcePauses(ctx, "")
	return q.releaseJobs(ctx, 0, q.db.ReleasableAll)
}

// succeeded clears the run of failures of a model and of the pool member that ran, empty for none.
func (q *Queue) succeeded(model, member string) {
	q.mu.Lock()
	for _, id := range []string{model, member} {
		delete(q.streaks, id)
		delete(q.failedAt, id)
	}
	q.mu.Unlock()
}

// failed counts a run's failure towards pausing its model, unless cause says nothing of the model.
// One on a pool's named member counts against that member, and against the pool only while no other
// member works, so a broken member doesn't stop the rest. A load that kept failing on idle cards
// would only do so again, so it pauses such a member at once and a model after half as many.
func (q *Queue) failed(job store.Job, cause error) {
	if !breaks(cause) {
		return
	}
	held, _ := errors.AsType[HeldError](cause)
	broken := held.Failed && !memoryWait(cause)
	q.mu.Lock()
	limit := q.breaker.After
	if job.Member != "" && job.Member != job.Model {
		if unloaded(cause) {
			q.markFailed(job.Member)
		}
		// Whether the pool still works doesn't go by what this job asked.
		plain := job
		plain.RequestSummary = nil
		works := q.sibling(plain) != ""
		after := limit
		if works && broken {
			after = min(after, 1)
		}
		tripped := q.count(job.Member, after)
		if works {
			q.mu.Unlock()
			if tripped {
				// The pool's work goes on, so no one is told that it waits.
				q.announcePauses(q.ctx, "")
			}
			return
		}
	}
	if broken {
		limit = (limit + 1) / 2
	}
	tripped := q.count(job.Model, limit)
	if tripped {
		// Its waiting jobs can't load it now, so other models wait for neither them nor its turn.
		maps.DeleteFunc(q.deferred, func(_ int64, d deferral) bool { return d.model == job.Model })
		if q.turn.model == job.Model {
			q.turn = turn{}
		}
	}
	q.mu.Unlock()
	if tripped {
		q.announcePauses(q.ctx, q.modelName(job.Model))
	}
}

// count adds a failure to the run of a model or pool member and pauses it once that reaches limit, 0
// for never, reporting whether it did; q.mu is held.
func (q *Queue) count(id string, limit int) bool {
	q.streaks[id]++
	if _, paused := q.paused[id]; paused || limit <= 0 || q.streaks[id] < limit {
		return false
	}
	pause := q.breaker.For
	until := time.Now().Add(pause)
	q.paused[id] = until
	slog.Warn("pause a model after repeated failures", "model", id, "failures", q.streaks[id], "until", until)
	q.wg.Go(func() {
		if wait(q.ctx, pause) != nil {
			return
		}
		q.mu.Lock()
		ended := q.paused[id].Equal(until)
		if ended {
			q.forgetFailures(id)
		}
		q.mu.Unlock()
		if ended && q.ctx.Err() == nil {
			q.announcePauses(q.ctx, "")
			q.releaseNext()
		}
	})
	return true
}

// forgetFailures ends a model's pause and has its next job try it afresh; q.mu is held. Its fleet row
// may still say it failed, so the time that was found is put past memberRest rather than dropped.
func (q *Queue) forgetFailures(id string) {
	delete(q.paused, id)
	delete(q.streaks, id)
	if _, seen := q.failedAt[id]; seen {
		q.failedAt[id] = time.Time{}
	}
}

// announcePauses tells administrators which models are paused, naming one just paused.
func (q *Queue) announcePauses(ctx context.Context, tripped string) {
	admins, err := q.db.Administrators(context.WithoutCancel(ctx))
	if err != nil {
		slog.Warn("tell administrators of paused models", "error", err)
		return
	}
	state := PausedModels{Models: q.Paused(), Tripped: tripped}
	for _, account := range admins {
		ModelsPaused.Publish(q.hub.Publish, account, state)
	}
}

// refusedAsAsked reports a request the generator refused for how it was asked, which the rest of its
// run on that model would likely meet too; a prompt refused for its content says nothing of theirs.
func refusedAsAsked(err error) bool {
	status, message := 0, ""
	if response, ok := errors.AsType[*radiance.HTTPError](err); ok {
		status, message = response.Status, response.Message
	} else if upstream, ok := errors.AsType[*remote.Error](err); ok {
		status, message = upstream.Status, upstream.Message+" "+upstream.Detail
	}
	return status >= http.StatusBadRequest && status < http.StatusInternalServerError && status != http.StatusTooManyRequests &&
		!hasErr[Permanent](err) && !radiance.ContentError(status, message)
}

// breaks reports whether a run's failure counts against its model: not a cancel, a request the
// person or Studio refused, one the generator rejected as asked, a prompt left Unwritten or a result Studio couldn't keep. A load the machine was too
// crowded for (`radiance.Crowded`) counts, as its tries are spent by then, and so does a run that
// went silent (nil).
func breaks(err error) bool {
	if err == nil {
		return true
	}
	status := 0
	if response, ok := errors.AsType[*radiance.HTTPError](err); ok {
		status = response.Status
	} else if upstream, ok := errors.AsType[*remote.Error](err); ok {
		status = upstream.Status
	}
	if errors.Is(err, context.Canceled) || Refusal(err) || hasErr[Permanent](err) || hasErr[Unwritten](err) || storageFault(err) {
		return false
	}
	return status == 0 || status >= http.StatusInternalServerError
}
