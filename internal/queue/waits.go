package queue

import (
	"cmp"
	"database/sql"
	"errors"
	"log/slog"
	"slices"

	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// Why a job waits when no one model is the reason.
const (
	PreparingPrompt  = "Preparing Prompt"
	WaitingForIdle   = "Waiting for Studio to Be Idle"
	WaitingForImages = "Waiting for Images to Finish"
	WaitingForWork   = "Waiting for Other Work to Finish"
)

// hold is why a waiting job isn't sent yet: the model it waits on, to load (why saying how far that
// is, once known) or to finish, else why.
// soon is one that a release already on its way decides again, so the job shows nothing for it.
type hold struct {
	model string
	loads bool
	soon  bool
	why   string
}

// runs reports whether h is another model's run, whose time left a waiting job shows (showWait).
func (h hold) runs(job jobs.Job) bool { return h.model != "" && h.model != job.Model && !h.loads }

// company is the waiting work the database holds that a job gives way to: people's, a video's
// images and that of the model holding its turn; quiet is whether people were here too recently,
// models what each account's work waits for (waitingModels), and videos the overdue videos that wait
// for no image (freeVideos).
type company struct {
	own, images, quiet, turn bool
	models                   []jobs.WaitingModel
	videos                   []int64
}

// companyOf reads the waiting work that job gives way to even once sent, a video to images however
// overdue its load was. Callers must not hold q.mu.
func (q *Queue) companyOf(job jobs.Job) company {
	return company{own: job.Background() && q.ownWorkWaitsDB(), images: job.Untaken() && q.imagesWaitDB(job)}
}

// companies is what company, waitingModels and freeVideos read, kept while nothing a job gives way to
// can have changed: until a job starts or arrives.
type companies struct {
	arrived int64
	own     *bool
	models  []jobs.WaitingModel
	videos  []int64
	turns   map[turnWait]bool
}

type turnWait struct {
	model string
	own   bool
}

// company reads the waiting work that job gives way to, reusing what kept already read. Callers must
// not hold q.mu.
func (q *Queue) company(job jobs.Job, kept *companies) company {
	if arrived := q.arrived.Load(); kept.turns == nil || kept.arrived != arrived {
		*kept = companies{arrived: arrived, turns: map[turnWait]bool{}}
	}
	// None while no load is deferred, which this pass may yet do.
	if kept.models == nil {
		kept.models = q.waitingModels()
	}
	if kept.videos == nil {
		kept.videos = q.freeVideos()
	}
	others := company{models: kept.models, videos: kept.videos, images: job.Untaken() && q.imagesWaitDB(job)}
	if job.Background() {
		if kept.own == nil {
			kept.own = new(q.ownWorkWaitsDB())
		}
		others.own = *kept.own
	}
	others.quiet = job.Background() && !others.own && q.quietHolds(job)
	// Another model holding its turn keeps it while its own waiting work remains, even between its jobs,
	// but for videos that wait for an image.
	q.mu.Lock()
	holder := q.turn.model
	held := holder != job.Model && q.hasTurn(holder)
	q.mu.Unlock()
	if held {
		wait := turnWait{holder, ownWork(job)}
		if _, known := kept.turns[wait]; !known {
			kept.turns[wait] = q.modelWaitsDB(wait.model, wait.own)
		}
		others.turn = kept.turns[wait]
	}
	return others
}

// givesWay is the work job lets go first, waiting or sent but not started: Dream's lets people's
// and a video the images it starts after. q.mu is held.
func (q *Queue) givesWay(job jobs.Job, others company) *hold {
	switch {
	case job.Background() && (others.own || q.ownWorkInFlight()):
		return &hold{why: WaitingForWork}
	case others.images:
		return &hold{why: WaitingForImages}
	}
	return nil
}

// waitsAlone is why a waiting job can't be sent now whatever else waits, nil when only that is left to
// ask: Studio's storage; its model's pause; then, for a cloud, upscale or audio job, its route's
// limit; and for an image or video, its rewrite, begun here. q.mu is held.
func (q *Queue) waitsAlone(job jobs.Job) *hold {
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
		if e := q.expansions[job.ID]; e.loading != "" {
			return &hold{model: e.loading, loads: true, why: e.why}
		}
		return &hold{why: PreparingPrompt}
	}
	return nil
}

// waitsFor is why a waiting job can't be sent now, nil when it can: what waitsAlone says, then for an
// image or video the jobs ahead of it, its model's run, the work it gives way to, another model's
// turn and last its own model's load. q.mu is held.
func (q *Queue) waitsFor(job jobs.Job, others company, ahead []int64) *hold {
	if h := q.waitsAlone(job); h != nil || !paced(job) {
		return h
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
	return q.waitsForLoad(job, others.models, others.videos)
}

// says is a hold as the account's waiting job shows it, naming a model only to an account that may
// use it. Callers must not hold q.mu.
func (q *Queue) says(h hold, account int64) string {
	switch {
	case h.model == "":
		return h.why
	case !q.mayUse(account, h.model):
		return WaitingForWork
	case h.loads:
		return cmp.Or(h.why, "Waiting for "+q.modelName(h.model)+" to load")
	}
	return "Waiting for " + q.modelName(h.model) + " to finish"
}

// mayUse reports whether an account may use model, not when that can't be read.
func (q *Queue) mayUse(account int64, model string) bool {
	a, err := q.db.Accounts.EnabledAccount(q.ctx, account)
	if err == nil {
		err = q.db.Accounts.CheckModel(q.ctx, a, model)
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) && !errors.Is(err, accounts.ErrModelAccess) && q.ctx.Err() == nil {
		slog.Warn("read whether an account may use a model; its jobs don't name it", "account", account, "error", err)
	}
	return err == nil
}

// showWaits shows on each of jobs that waits unsent what holds it, or clears that for an empty hold,
// in one write for each wording and one event an account, as a stream holds few and a queue may be
// long. Callers hold q.creating, so none is sent meanwhile, and not q.mu.
func (q *Queue) showWaits(jobs []jobs.Job, h hold) {
	said := map[int64]string{}
	ids := map[string][]int64{}
	for _, job := range jobs {
		why, ok := said[job.AccountID]
		if !ok {
			why = q.says(h, job.AccountID)
			said[job.AccountID] = why
		}
		if job.Waiting != why && q.activeRun(job.ID) == nil {
			ids[why] = append(ids[why], job.ID)
		}
	}
	for why, ids := range ids {
		q.setWaits(ids, why)
	}
}

// setWaits writes why the jobs ids wait and tells their accounts.
func (q *Queue) setWaits(ids []int64, why string) {
	changed, err := q.db.Jobs.SetWaiting(q.ctx, ids, why)
	if err != nil {
		if q.ctx.Err() == nil {
			slog.Warn("show why jobs wait", "jobs", len(ids), "error", err)
		}
		return
	}
	changed = slices.DeleteFunc(changed, jobs.Job.Unseen)
	q.Annotate(q.ctx, changed)
	accounts := map[int64][]jobs.Job{}
	for _, job := range changed {
		accounts[job.AccountID] = append(accounts[job.AccountID], job)
	}
	for account, waiting := range accounts {
		jobs.QueueMoved.Publish(q.hub.Publish, account, waiting)
	}
}

// runWait is a job's wait for a run on another model: the reason shown and the time left last sent
// with it.
type runWait struct {
	account          int64
	model, why, left string
}

// showWait shows that job waits for the run on h's model, and about how long that has left where it
// may name the model. Only the reason is written, so a new estimate is sent without touching the
// database. Callers hold q.creating and not q.mu.
func (q *Queue) showWait(job jobs.Job, h hold) {
	why := q.says(h, job.AccountID)
	if why == WaitingForWork {
		q.showWaits([]jobs.Job{job}, h)
		return
	}
	left := q.finishesIn(h.model)
	q.mu.Lock()
	was := q.runWaits[job.ID]
	q.runWaits[job.ID] = runWait{job.AccountID, h.model, why, left}
	q.mu.Unlock()
	if job.Waiting != why {
		q.showWaits([]jobs.Job{job}, h)
		return
	}
	if was.left == left {
		return
	}
	shown, err := q.db.Jobs.Job(q.ctx, job.AccountID, job.ID)
	if err != nil {
		if q.ctx.Err() == nil {
			slog.Warn("show how long a job waits", "job", job.ID, "error", err)
		}
		return
	}
	if shown.Unseen() {
		return
	}
	waiting := []jobs.Job{shown}
	q.Annotate(q.ctx, waiting)
	jobs.QueueMoved.Publish(q.hub.Publish, job.AccountID, waiting)
}

// waitLeft is about how long the run a waiting job shows it waits for has left, as finishesIn says
// it. Callers must not hold q.mu.
func (q *Queue) waitLeft(job jobs.Job) string {
	q.mu.Lock()
	w, ok := q.runWaits[job.ID]
	q.mu.Unlock()
	if !ok || job.Waiting != w.why {
		return ""
	}
	return q.finishesIn(w.model)
}
