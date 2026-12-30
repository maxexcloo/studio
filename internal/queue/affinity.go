package queue

import (
	"cmp"
	"context"
	"fmt"
	"log/slog"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// affinityLimit is how long a job that needs its model loaded waits while Radiance runs another
// of Studio's models before it is overdue: other accounts' models then start nothing new until it
// has gone, so no account's work starves and Radiance never juggles two of Studio's models at once.
// A video's load still waits for the images it starts after, however overdue, and holds nothing back
// until none waits, so neither waits for the other (freeVideos).
// An account's own loaded model finishes the work queued for it first (due).
var affinityLimit = 5 * time.Minute

// fleetFresh is how often the queue reads Radiance's fleet to steer by; past fleetStale it steers
// by nothing, leaving every job free to load its model.
const (
	fleetFresh = 5 * time.Second
	fleetStale = 30 * time.Second
)

// fleetReader is a provider that reads Radiance's fleet and model cards.
type fleetReader interface {
	fleet(context.Context) (radiance.Fleet, map[string]radiance.Model, error)
}

type fleetView struct {
	fleet radiance.Fleet
	cards map[string]radiance.Model
	at    time.Time
}

// turn is the model whose overdue load last ran and when: it keeps its turn for affinityLimit, so
// the rest of its waiting work runs before the next overdue load evicts it, except videos that start
// after a waiting image, which hold no turn.
type turn struct {
	model string
	since time.Time
}

// hasTurn reports whether model's overdue load ran within affinityLimit; q.mu is held.
func (q *Queue) hasTurn(model string) bool {
	return q.turn.model == model && time.Since(q.turn.since) < affinityLimit
}

// overdue reports whether a job's load has waited affinityLimit; q.mu is held.
func (q *Queue) overdue(id int64) bool {
	d, ok := q.deferred[id]
	return ok && time.Since(d.since) >= affinityLimit
}

// deferral is a job waiting for another model to finish before its own loads.
type deferral struct {
	since time.Time
	own   bool
	slot
	model string
}

// modelRows are the fleet rows a request for model reaches: the model's by ID or alias, else
// its pool members'.
func modelRows(fleet radiance.Fleet, cards map[string]radiance.Model, model string) []radiance.FleetModel {
	ids := append([]string{model}, cards[model].Pool...)
	var rows []radiance.FleetModel
	for _, m := range fleet.Models {
		if !m.Adapter && slices.ContainsFunc(ids, func(id string) bool { return m.ID == id || slices.Contains(m.Aliases, id) }) {
			rows = append(rows, m)
		}
	}
	return rows
}

func resident(m radiance.FleetModel) bool { return m.State == "resident" }

// ensureFleet reads Radiance's fleet before scheduling when what the queue holds is missing,
// stale, or dirty after a model started or finished, so affinity sees which models are resident.
func (q *Queue) ensureFleet(ctx context.Context) {
	q.mu.Lock()
	fresh := q.view != nil && !q.fleetDirty && time.Since(q.view.at) < fleetFresh
	q.mu.Unlock()
	if fresh {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	q.readFleet(ctx)
}

func (q *Queue) readFleet(ctx context.Context) {
	for _, provider := range q.providers {
		if reader, ok := provider.(fleetReader); ok {
			ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
			defer cancel()
			fleet, cards, err := reader.fleet(ctx)
			if err == nil {
				q.mu.Lock()
				q.view = &fleetView{fleet, cards, time.Now()}
				q.fleetDirty = false
				q.noteFailed(fleet)
				q.mu.Unlock()
			}
			return
		}
	}
}

// knownModel reports whether Radiance lists model by ID or alias, or true while its fleet can't be
// read, so an outage doesn't refuse work.
func (q *Queue) knownModel(ctx context.Context, model string) bool {
	q.ensureFleet(ctx)
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.view == nil || time.Since(q.view.at) > fleetStale {
		return true
	}
	_, listed := q.view.cards[model]
	return listed || len(modelRows(q.view.fleet, q.view.cards, model)) > 0
}

// warm reports whether Radiance's fleet is known and shows a model a request for model reaches
// resident; q.mu is held.
func (q *Queue) warm(model string) (known, warm bool) {
	if q.view == nil || time.Since(q.view.at) > fleetStale {
		return false, false
	}
	return true, slices.ContainsFunc(modelRows(q.view.fleet, q.view.cards, model), resident)
}

// loaded reports whether model runs now or is resident, or ran last while Radiance's fleet isn't
// known; q.mu is held.
func (q *Queue) loaded(model string) bool {
	known, warm := q.warm(model)
	return warm || q.inFlight(model) || !known && model == q.lastModel
}

// How soon a model can start, soonest first: one running, one resident, one parked in host memory,
// which Radiance restores in under a second, and one it reads from disk.
const (
	heatActive = iota
	heatResident
	heatParked
	heatCold
)

// heat is how soon model can start, every idle model counting as resident while Radiance's fleet
// isn't known; q.mu is held.
func (q *Queue) heat(model string) int {
	if q.inFlight(model) {
		return heatActive
	}
	if known, warm := q.warm(model); !known || warm {
		return heatResident
	}
	if slices.ContainsFunc(modelRows(q.view.fleet, q.view.cards, model), func(m radiance.FleetModel) bool { return m.State == "parked" }) {
		return heatParked
	}
	return heatCold
}

// slot is the waiting jobs that share a line: one account's, of one tier and kind (images or videos).
type slot struct {
	account int64
	tier    int
	video   bool
}

func slotOf(job store.Job) slot { return slot{job.AccountID, job.Tier(), job.Kind == "video"} }

// byAffinity orders the waiting jobs of each slot by model, so one model's run back to back: the
// model holding its turn first, then by heat, then the model that ran last, then as they line up.
// It only breaks ties: tiers, images before videos and the turns ReleasableAll gives the accounts
// all stand. An account's jobs keep the order shown while one a person moved waits among them.
func (q *Queue) byAffinity(jobs []store.Job) []store.Job {
	q.mu.Lock()
	defer q.mu.Unlock()
	type line struct {
		account int64
		dream   bool
	}
	moved := map[line]bool{}
	for _, job := range jobs {
		if job.Moved {
			moved[line{job.AccountID, job.Background()}] = true
		}
	}
	slots := map[slot][]int{}
	for i, job := range jobs {
		if paced(job) && !moved[line{job.AccountID, job.Background()}] {
			slots[slotOf(job)] = append(slots[slotOf(job)], i)
		}
	}
	type rank struct{ heat, last, first int }
	ordered := slices.Clone(jobs)
	for _, indexes := range slots {
		ranks := map[string]rank{}
		group := make([]store.Job, len(indexes))
		for i, at := range indexes {
			job := jobs[at]
			group[i] = job
			if _, ok := ranks[job.Model]; ok {
				continue
			}
			r := rank{heat: q.heat(job.Model), last: 1, first: i}
			if q.hasTurn(job.Model) {
				r.heat = -1
			}
			if job.Model == q.lastModel {
				r.last = 0
			}
			ranks[job.Model] = r
		}
		slices.SortStableFunc(group, func(a, b store.Job) int {
			x, y := ranks[a.Model], ranks[b.Model]
			return cmp.Or(cmp.Compare(x.heat, y.heat), cmp.Compare(x.last, y.last), cmp.Compare(x.first, y.first))
		})
		for i, at := range indexes {
			ordered[at] = group[i]
		}
	}
	return ordered
}

// waitingModels are the models each account's unheld work waits for, read only while a load is
// deferred, as only due asks. Callers must not hold q.mu.
func (q *Queue) waitingModels() []store.WaitingModel {
	q.mu.Lock()
	none := len(q.deferred) == 0
	q.mu.Unlock()
	if none {
		return nil
	}
	models, err := q.db.WaitingModels(q.ctx, q.pausedModels())
	if err != nil && q.ctx.Err() == nil {
		slog.Error("read the models work waits for; overdue loads go first", "error", err)
	}
	return models
}

// freeVideos are the waiting videos with an overdue load that start after no waiting image: only
// theirs hold other models back. One that turns overdue after this read holds nothing until the next
// pass, nor does any when the queue can't be read. Callers must not hold q.mu.
func (q *Queue) freeVideos() []int64 {
	q.mu.Lock()
	var overdue []int64
	for id, d := range q.deferred {
		if d.video && q.active[id] == nil && q.overdue(id) {
			overdue = append(overdue, id)
		}
	}
	q.mu.Unlock()
	if overdue == nil {
		return nil
	}
	free, err := q.db.VideosFree(q.ctx, overdue, q.pausedModels())
	if err != nil && q.ctx.Err() == nil {
		slog.Error("read the images overdue videos wait for; the videos hold nothing back", "error", err)
	}
	// Never nil, which company would read again.
	return append([]int64{}, free...)
}

// due reports whether a job's overdue load goes before other models. It doesn't while its own
// account has work waiting for another model that is loaded: affinityLimit keeps one account from
// starving another, never a model from finishing the work its account queued for it. q.mu is held.
func (q *Queue) due(id int64, waiting []store.WaitingModel) bool {
	if !q.overdue(id) {
		return false
	}
	if r := q.active[id]; r != nil && r.paced {
		return true
	}
	d := q.deferred[id]
	return !slices.ContainsFunc(waiting, func(w store.WaitingModel) bool {
		return w.Account == d.account && w.Own == d.own && w.Model != d.model && q.loaded(w.Model)
	})
}

// waitsForLoad is the model job waits on, to load or to finish, nil for none; waiting is as
// waitingModels read it, and free as freeVideos did. q.mu is held.
func (q *Queue) waitsForLoad(job store.Job, waiting []store.WaitingModel, free []int64) *hold {
	var next *deferral
	var running bool
	for id, d := range q.deferred {
		// An overdue load holds the other models until Radiance has run it.
		r := q.active[id]
		if r != nil && (!r.paced || r.resting) {
			continue
		}
		// A waiting video that itself waits for an image holds nothing back, or neither would start.
		if d.video && r == nil && !slices.Contains(free, id) {
			continue
		}
		// The account whose model least recently took a turn goes first, so one person's many
		// models don't each go before another person's one.
		if (d.own || !ownWork(job)) && q.due(id, waiting) && (next == nil ||
			cmp.Or(q.turns[d.account].Compare(q.turns[next.account]), d.since.Compare(next.since)) < 0) {
			next, running = &d, r != nil
		}
	}
	// A turn is its slot's, whose order says which model takes it, and a job a person moved goes
	// before the rest of its account's.
	mine := next != nil && !running && next.slot == slotOf(job)
	ahead := next != nil && !running && job.Moved && next.account == job.AccountID
	if next != nil && !mine && !ahead && next.model != job.Model && !q.hasTurn(job.Model) {
		if running {
			// As below, should the load's run end during this pass.
			q.passed[next.model] = true
		}
		return &hold{model: next.model, loads: true}
	}
	known, warm := q.warm(cmp.Or(job.Member, job.Model))
	other := q.otherModel(job, ownWork(job))
	d, deferred := q.deferred[job.ID]
	if !deferred {
		d = deferral{time.Now(), ownWork(job), slotOf(job), job.Model}
	}
	if known && !warm && other != "" {
		q.deferred[job.ID] = d
		// Should that run end during this pass, the next one starts this job rather than a later one.
		q.passed[other] = true
		return &hold{model: other}
	}
	turns := mine || q.due(job.ID, waiting)
	if turns && !q.hasTurn(job.Model) {
		q.turn = turn{job.Model, time.Now()}
		q.turns[job.AccountID] = q.turn.since
	}
	if turns || job.Moved && known && !warm {
		// Its load counts as overdue while it runs, so no loaded model starts beside it.
		if time.Since(d.since) < affinityLimit {
			d.since = time.Now().Add(-affinityLimit)
		}
		q.deferred[job.ID] = d
	} else {
		delete(q.deferred, job.ID)
	}
	return nil
}

// finishesIn says about how long the run on model has left, from its pace so far, as ", about 3
// min"; empty while that can't be told. Callers must not hold q.mu.
func (q *Queue) finishesIn(model string) string {
	q.mu.Lock()
	var runs []*run
	for _, r := range q.active {
		if r.model == model && r.paced {
			runs = append(runs, r)
		}
	}
	q.mu.Unlock()
	var left time.Duration
	for _, r := range runs {
		r.mu.Lock()
		runLeft, ok := remaining(r.job, r.sent)
		r.mu.Unlock()
		if !ok {
			return ""
		}
		left = max(left, runLeft)
	}
	switch {
	case len(runs) == 0:
		return ""
	case left < time.Minute:
		return ", under a minute"
	}
	return fmt.Sprintf(", about %d min", int(left.Round(time.Minute)/time.Minute))
}

// modelName is a model as Studio names it everywhere; callers must not hold q.mu.
func (q *Queue) modelName(model string) string {
	var card radiance.Model
	q.mu.Lock()
	if q.view != nil {
		card = q.view.cards[model]
	}
	q.mu.Unlock()
	return radiance.NameOfCard(q.ctx, q.db, model, card)
}

// pruneDeferred forgets deferrals and run waits of jobs that no longer wait to be released, except
// an overdue load Radiance is running: of every account when account is 0, else of that account's.
func (q *Queue) pruneDeferred(jobs []store.Job, account int64) {
	q.mu.Lock()
	defer q.mu.Unlock()
	for id, d := range q.deferred {
		if r := q.active[id]; r != nil && r.paced {
			continue
		}
		if (account == 0 || d.account == account) && !slices.ContainsFunc(jobs, func(job store.Job) bool { return job.ID == id }) {
			delete(q.deferred, id)
		}
	}
	for id, w := range q.runWaits {
		if (account == 0 || w.account == account) && !slices.ContainsFunc(jobs, func(job store.Job) bool { return job.ID == id }) {
			delete(q.runWaits, id)
		}
	}
}
