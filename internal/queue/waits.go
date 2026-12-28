package queue

import (
	"log/slog"
	"slices"

	"github.com/maxexcloo/studio/internal/store"
)

// Why a job waits when no one model is the reason.
const (
	PreparingPrompt  = "Preparing Prompt"
	WaitingForIdle   = "Waiting for Studio to Be Idle"
	WaitingForImages = "Waiting for Images to Finish"
	WaitingForWork   = "Waiting for Other Work to Finish"
)

// hold is why a waiting job isn't sent yet: the model it waits on, to load or to finish, else why.
// soon is one that a release already on its way decides again, so the job shows nothing for it.
type hold struct {
	model string
	loads bool
	soon  bool
	why   string
}

// company is the waiting work the database holds that a job gives way to: people's, a video's
// images and that of the model holding its turn; quiet is whether people were here too recently.
type company struct{ own, images, quiet, turn bool }

// companyOf reads the waiting work that job gives way to even once sent. Callers must not hold q.mu.
func (q *Queue) companyOf(job store.Job) company {
	return company{own: job.Background() && q.ownWorkWaitsDB(), images: job.Untaken() && q.imagesWaitDB(job)}
}

// givesWay is the work job lets go first, waiting or sent but not started: Dream's lets people's
// and a video the images it starts after. q.mu is held.
func (q *Queue) givesWay(job store.Job, others company) *hold {
	switch {
	case job.Background() && (others.own || q.ownWorkInFlight()):
		return &hold{why: WaitingForWork}
	case others.images:
		return &hold{why: WaitingForImages}
	}
	return nil
}

// waitsFor is why a waiting job can't be sent now, nil when it can: Studio's storage; its
// model's pause; then, for a cloud, upscale or audio job, its route's limit; for an image or video, its rewrite, the jobs
// ahead of it, its model's run, the work it gives way to, another model's turn and last its own
// model's load. q.mu is held.
func (q *Queue) waitsFor(job store.Job, others company, ahead []int64) *hold {
	if q.storage != nil {
		return &hold{why: WaitingForStorage}
	}
	if _, paused := q.paused[job.Model]; paused {
		return &hold{why: PausedAfterFailures}
	}
	if !paced(job) {
		if q.routeFull(job) {
			return &hold{why: WaitingForWork}
		}
		return nil
	}
	fresh := q.expandHook != nil && q.expansions[job.ID] == nil
	if fresh {
		q.expandAhead(job)
	}
	if fresh || q.rewriting(job.ID) {
		if q.inFlight(job.Model) {
			return &hold{model: job.Model}
		}
		return &hold{why: PreparingPrompt}
	}
	for _, id := range ahead {
		if q.expansions[id] != nil && !q.rewriting(id) {
			return &hold{soon: true}
		}
	}
	if q.inFlight(job.Model) {
		q.passed[job.Model] = true
		return &hold{model: job.Model}
	}
	// A passed model whose run has since ended has a pass of its own coming for its next job;
	// starting another model's now would come between them.
	for model := range q.passed {
		if !q.inFlight(model) {
			return &hold{soon: true}
		}
	}
	if h := q.givesWay(job, others); h != nil {
		return h
	}
	if others.quiet {
		return &hold{why: WaitingForIdle}
	}
	if job.Background() && q.textHolds > 0 {
		return &hold{why: WaitingForWork}
	}
	if others.turn && q.turn.model != job.Model && q.hasTurn(q.turn.model) {
		return &hold{model: q.turn.model}
	}
	return q.waitsForLoad(job)
}

// says is a hold as the waiting job shows it, empty for one decided again soon. Callers must not
// hold q.mu.
func (q *Queue) says(h hold) string {
	switch {
	case h.model == "":
		return h.why
	case h.loads:
		return "Waiting for " + q.modelName(h.model) + " to load"
	}
	return "Waiting for " + q.modelName(h.model) + " to finish"
}

// showWaits shows on each of jobs that waits unsent why it does, or clears that when why is empty,
// in one write and one event an account, as a stream holds few and a queue may be long. Callers
// hold q.creating, so none is sent meanwhile, and not q.mu.
func (q *Queue) showWaits(jobs []store.Job, why string) {
	var ids []int64
	for _, job := range jobs {
		if job.Waiting != why && q.activeRun(job.ID) == nil {
			ids = append(ids, job.ID)
		}
	}
	if len(ids) == 0 {
		return
	}
	changed, err := q.db.SetWaiting(q.ctx, ids, why)
	if err != nil {
		if q.ctx.Err() == nil {
			slog.Warn("show why jobs wait", "jobs", len(ids), "error", err)
		}
		return
	}
	changed = slices.DeleteFunc(changed, store.Job.Unseen)
	q.Annotate(q.ctx, changed)
	accounts := map[int64][]store.Job{}
	for _, job := range changed {
		accounts[job.AccountID] = append(accounts[job.AccountID], job)
	}
	for account, jobs := range accounts {
		store.QueueMoved.Publish(q.hub.Publish, account, jobs)
	}
}

// runWait is a job's wait for a run on another model: the reason shown and the time left last sent
// with it.
type runWait struct {
	account          int64
	model, why, left string
}

// showWait shows that job waits for the run on model, and about how long that has left. Only the
// reason is written, so a new estimate is sent without touching the database. Callers hold
// q.creating and not q.mu.
func (q *Queue) showWait(job store.Job, why, model string) {
	left := q.finishesIn(model)
	q.mu.Lock()
	was := q.runWaits[job.ID]
	q.runWaits[job.ID] = runWait{job.AccountID, model, why, left}
	q.mu.Unlock()
	if job.Waiting != why {
		q.showWaits([]store.Job{job}, why)
		return
	}
	if was.left == left {
		return
	}
	shown, err := q.db.Job(q.ctx, job.AccountID, job.ID)
	if err != nil {
		if q.ctx.Err() == nil {
			slog.Warn("show how long a job waits", "job", job.ID, "error", err)
		}
		return
	}
	if shown.Unseen() {
		return
	}
	jobs := []store.Job{shown}
	q.Annotate(q.ctx, jobs)
	store.QueueMoved.Publish(q.hub.Publish, job.AccountID, jobs)
}

// waitLeft is about how long the run a waiting job shows it waits for has left, as finishesIn says
// it. Callers must not hold q.mu.
func (q *Queue) waitLeft(job store.Job) string {
	q.mu.Lock()
	w, ok := q.runWaits[job.ID]
	q.mu.Unlock()
	if !ok || job.Waiting != w.why {
		return ""
	}
	return q.finishesIn(w.model)
}
