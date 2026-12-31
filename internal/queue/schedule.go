package queue

import (
	"context"
	"encoding/json"
	"log/slog"
	"maps"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/queue/rewrites"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// launch starts a job's run, or returns nil and leaves a queued Radiance job waiting while its
// request is rewritten or another request on its model is in flight: Radiance renders every
// request it holds for a model together, so a second would make both finish late rather than the
// first sooner. A job that needs its model loaded waits while another model runs (waitsForLoad),
// Dream's waiting work also waits while anyone's own work runs or waits, and a video while an image
// it starts after waits, as every model shares the GPUs (waitsFor). A job left waiting shows why,
// and launch returns what holds it, empty where that is decided again soon. ahead are the jobs before it in this pass
// that were still being rewritten: one that is ready by now goes first.
func (q *Queue) launch(job jobs.Job, ahead ...int64) (*run, hold) {
	active, h := q.try(job, &companies{}, ahead)
	if active == nil {
		q.showHold(job, h)
	}
	return active, h
}

// showHold shows what holds a job that try left waiting. Callers hold q.creating and not q.mu.
func (q *Queue) showHold(job jobs.Job, h hold) {
	switch {
	case h == hold{}:
	case h.runs(job):
		q.showWait(job, h)
	default:
		q.showWaits([]jobs.Job{job}, h)
	}
}

// try is launch without showing what holds a job left waiting, which a pass does for many at once;
// kept is what the pass has read of the other waiting work.
func (q *Queue) try(job jobs.Job, kept *companies, ahead []int64) (*run, hold) {
	waits := job.Status == "queued" && job.RadianceID == ""
	var side bool
	var others company
	if waits && paced(job) {
		job, side = q.place(job)
		// One whose request is still being rewritten waits whatever else does, so nothing else is read.
		q.mu.Lock()
		var h *hold
		if !q.draining {
			h = q.waitsAlone(job)
		}
		q.mu.Unlock()
		if h != nil {
			return nil, *h
		}
		others = q.company(job, kept)
	}
	q.mu.Lock()
	if q.draining {
		q.mu.Unlock()
		return nil, hold{}
	}
	if waits {
		if h := q.waitsFor(job, others, ahead); h != nil {
			q.mu.Unlock()
			if h.soon {
				return nil, hold{}
			}
			return nil, *h
		}
	}
	ctx := radiance.WithTrace(q.ctx)
	var rewritten *rewrites.Rewritten
	if ahead, ok := q.rewriter.Take(job.ID); ok {
		rewritten, ctx = &ahead, ahead.Trace
	}
	ctx, cancel := context.WithCancel(ctx)
	active := &run{paced: paced(job), dream: job.Background(), own: ownWork(job), model: job.Model, member: job.Member, route: job.Route(), job: job, rewritten: rewritten,
		cancel: cancel, done: make(chan struct{}), submitted: make(chan struct{})}
	if active.paced {
		q.lastModel = active.model
		q.fleetDirty = true
		q.side, q.placed = side, time.Now()
	}
	q.active[job.ID] = active
	q.arrived.Add(1)
	q.mu.Unlock()
	if active.paced {
		q.invalidateFleet()
	}
	q.wg.Go(func() {
		defer cancel()
		if err := q.process(ctx, active); err != nil && q.ctx.Err() == nil {
			slog.Error("update generation job", "id", job.ID, "error", err)
		}
		active.mu.Lock()
		ended := active.job.Status != "queued"
		active.mu.Unlock()
		q.mu.Lock()
		if paced(job) {
			q.lastModel = active.model
			q.fleetDirty = true
		}
		if ended {
			delete(q.stopped, job.ID)
		}
		delete(q.deferred, job.ID)
		delete(q.runWaits, job.ID)
		delete(q.active, job.ID)
		close(active.done)
		q.wakeTextLocked()
		q.mu.Unlock()
		if paced(job) {
			q.invalidateFleet()
		}
		q.releaseNext()
	})
	return active, hold{}
}

// ownWork reports whether a job is someone's own work on Radiance, which shares its GPUs with Dream's.
func ownWork(job jobs.Job) bool {
	return !job.Background() && onRadiance(job)
}

// onRadiance reports whether a job runs on Radiance rather than the cloud.
func onRadiance(job jobs.Job) bool {
	return job.Provider == "" || job.Provider == provenance.ProviderRadiance
}

// ownWorkInFlight reports whether anyone's own work on Radiance is in flight or deferred;
// q.mu is held.
func (q *Queue) ownWorkInFlight() bool {
	for _, other := range q.active {
		if other.own {
			return true
		}
	}
	for _, d := range q.deferred {
		if d.own {
			return true
		}
	}
	return false
}

// pausedModels lists the models paused after failures as a JSON array. Callers must not hold q.mu.
func (q *Queue) pausedModels() string {
	q.mu.Lock()
	defer q.mu.Unlock()
	// Never null, which no model would differ from.
	models, _ := json.Marshal(slices.AppendSeq([]string{}, maps.Keys(q.paused)))
	return string(models)
}

// ownWorkWaitsDB reports whether anyone's own work waits unheld in the database. Callers must not
// hold q.mu. When the queue can't be read, Dream's work waits for a later release.
func (q *Queue) ownWorkWaitsDB() bool {
	waits, err := q.db.Jobs.OwnWorkWaits(q.ctx, q.pausedModels())
	if err != nil && q.ctx.Err() == nil {
		slog.Error("read waiting work; Dream's waits", "error", err)
	}
	return waits || err != nil
}

// modelWaitsDB reports whether model's work waits unheld, people's own only when ownOnly, but for
// videos that start after a waiting image, as that image would otherwise wait for them in turn. A
// failed read counts as waiting, so the turn holds. Callers must not hold q.mu.
func (q *Queue) modelWaitsDB(model string, ownOnly bool) bool {
	waits, err := q.db.Jobs.ModelWaits(q.ctx, model, ownOnly, q.pausedModels())
	if err != nil && q.ctx.Err() == nil {
		slog.Error("read the turn's waiting work; the job waits", "model", model, "error", err)
	}
	return waits || err != nil
}

// imagesWaitDB reports whether an image waits unheld in the database that a video starts after,
// Dream's counting only for Dream's video and none its account placed after it. An overdue load or
// its model's turn never takes a video ahead of them. Callers must not hold q.mu. When the queue
// can't be read, the video waits for a later release.
func (q *Queue) imagesWaitDB(video jobs.Job) bool {
	waits, err := q.db.Jobs.ImagesWait(q.ctx, video, q.pausedModels())
	if err != nil && q.ctx.Err() == nil {
		slog.Error("read waiting images; the video waits", "error", err)
	}
	return waits || err != nil
}

// routeFull reports whether a job's route has as many runs in flight as it takes, so the job waits
// in Studio's queue, where its order holds, rather than in Radiance's or the cloud's, where its
// time counts against its request's; q.mu is held. Paced routes run one per model instead.
func (q *Queue) routeFull(job jobs.Job) bool {
	limit := 0
	switch {
	case job.Provider == provenance.ProviderCloud:
		limit = q.runLimits.Cloud
	case job.Route() == "upscale":
		limit = q.runLimits.Upscale
	case job.Route() == "audio":
		limit = q.runLimits.Audio
	}
	if limit <= 0 {
		return false
	}
	for _, other := range q.active {
		if other.route == job.Route() {
			limit--
		}
	}
	return limit <= 0
}

// RunLimits are how many upscale, audio and each kind of cloud runs may be in flight at once.
type RunLimits struct{ Upscale, Audio, Cloud int }

// LimitRuns sets how many upscale, audio and cloud runs may be in flight at once.
func (q *Queue) LimitRuns(limits RunLimits) {
	q.mu.Lock()
	q.runLimits = limits
	q.mu.Unlock()
}

// paced reports whether a job is a Radiance image or video request, which runs one per model.
func paced(job jobs.Job) bool {
	return job.Route() == "image" || job.Route() == "video"
}

// inFlight reports whether a Radiance request on model is in flight; q.mu is held.
func (q *Queue) inFlight(model string) bool {
	for _, other := range q.active {
		if other.paced && other.model == model {
			return true
		}
	}
	return false
}

// busyModels are the models with a Radiance request in flight.
func (q *Queue) busyModels() map[string]bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	busy := map[string]bool{}
	for _, other := range q.active {
		if other.paced {
			busy[other.model] = true
		}
	}
	return busy
}

// otherModelBusy reports whether a Radiance request on another model than job's is in flight.
func (q *Queue) otherModelBusy(job jobs.Job) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.otherModel(job, false) != ""
}

// otherModel is the model of a Radiance request in flight on another model than job's, counting
// only someone's own work when own is set, or empty for none; q.mu is held.
func (q *Queue) otherModel(job jobs.Job, own bool) string {
	for _, other := range q.active {
		if other.paced && !other.resting && other.model != job.Model && (!own || other.own) {
			return other.model
		}
	}
	return ""
}

// freeModel lets the next request on a run's model start while Studio saves the run's results.
func (q *Queue) freeModel(active *run) {
	q.mu.Lock()
	paced := active.paced
	if paced {
		q.lastModel = active.model
		q.fleetDirty = true
	}
	active.paced = false
	delete(q.deferred, active.job.ID)
	q.wakeTextLocked()
	q.mu.Unlock()
	if paced {
		q.invalidateFleet()
		q.wg.Go(q.releaseNext)
	}
}

// releaseNext starts the waiting jobs whose model is now free, the account's own work first. While a
// pass is yet to begin, as another runs, the rest leave what freed them to it, so many jobs or
// rewrites ending together take one pass.
func (q *Queue) releaseNext() {
	select {
	case q.again <- struct{}{}:
	default:
		return
	}
	q.releasing.Lock()
	defer q.releasing.Unlock()
	<-q.again
	q.mu.Lock()
	draining := q.draining
	q.mu.Unlock()
	if draining {
		return
	}
	if err := q.releaseWaiting(q.ctx, 0, q.db.Jobs.ReleasableAll); err != nil && q.ctx.Err() == nil {
		slog.Error("start the next waiting job", "error", err)
	}
}
