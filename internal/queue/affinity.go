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
// of Studio's models before it is overdue: other models then start nothing new until it has gone,
// so no model's work starves and Radiance never juggles two of Studio's models at once.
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
// the rest of its waiting work runs before the next overdue load evicts it.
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
	since   time.Time
	own     bool
	account int64
	model   string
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

// byAffinity orders each account's waiting jobs within one tier and kind (images or videos),
// grouping jobs of the same model together so queued work for an active, resident, or chosen model
// runs back-to-back before loading another model, except a load that is overdue, whose model then
// takes its turn. It only breaks ties: tiers, images before videos and the turns ReleasableAll
// gives the accounts all stand.
func (q *Queue) byAffinity(jobs []store.Job) []store.Job {
	q.mu.Lock()
	defer q.mu.Unlock()
	activeModel := map[string]bool{}
	for _, other := range q.active {
		if other.paced {
			activeModel[other.model] = true
		}
	}
	type slot struct {
		account int64
		tier    int
		video   bool
	}
	slots := map[slot][]int{}
	for i, job := range jobs {
		key := slot{job.AccountID, job.Tier(), job.Kind == "video"}
		slots[key] = append(slots[key], i)
	}
	type rank struct {
		tier   int
		sticky int
		first  int
	}
	ordered := slices.Clone(jobs)
	for _, indexes := range slots {
		group := make([]store.Job, len(indexes))
		modelRank := map[string]rank{}
		for i, at := range indexes {
			job := jobs[at]
			group[i] = job
			if !paced(job) {
				continue
			}
			// The model holding its turn goes before another model's overdue load.
			tier := 3
			if q.hasTurn(job.Model) {
				tier = 0
			} else if q.overdue(job.ID) {
				tier = 1
			} else if known, warm := q.warm(job.Model); !known || warm || activeModel[job.Model] {
				tier = 2
			}
			sticky := 2
			switch {
			case activeModel[job.Model]:
				sticky = 0
			case job.Model == q.lastModel:
				sticky = 1
			}
			if cur, ok := modelRank[job.Model]; !ok {
				modelRank[job.Model] = rank{tier: tier, sticky: sticky, first: i}
			} else {
				if tier < cur.tier {
					cur.tier = tier
				}
				modelRank[job.Model] = cur
			}
		}
		orderOf := func(pos int, job store.Job) rank {
			if !paced(job) {
				return rank{tier: 2, sticky: 2, first: pos}
			}
			return modelRank[job.Model]
		}
		type item struct {
			job  store.Job
			rank rank
		}
		ranked := make([]item, len(group))
		for i, job := range group {
			ranked[i] = item{job: job, rank: orderOf(i, job)}
		}
		slices.SortStableFunc(ranked, func(a, b item) int {
			return cmp.Or(
				cmp.Compare(a.rank.tier, b.rank.tier),
				cmp.Compare(a.rank.sticky, b.rank.sticky),
				cmp.Compare(a.rank.first, b.rank.first),
			)
		})
		for i, at := range indexes {
			ordered[at] = ranked[i].job
		}
	}
	return ordered
}

// waitsForLoad says why a job waits, empty when it goes: it needs its model loaded while Radiance
// runs another of Studio's models, someone's own for their own work, which the load would slow or
// evict; or the longest overdue load is another model's, which goes once Radiance's work on other
// models ends, unless the job's model holds the turn its own overdue load took. Dream's work gives
// way to any overdue load, someone's own only to own. after is the model whose run it waits to
// finish, if any. q.mu is held.
func (q *Queue) waitsForLoad(job store.Job) (why, after string) {
	var due *deferral
	for id, d := range q.deferred {
		// An overdue load holds the other models until Radiance has run it.
		if r := q.active[id]; r != nil && !r.paced {
			continue
		}
		// The account whose model least recently took a turn goes first, so one person's many
		// models don't each go before another person's one.
		if (d.own || !ownWork(job)) && time.Since(d.since) >= affinityLimit && (due == nil ||
			cmp.Or(q.turns[d.account].Compare(q.turns[due.account]), d.since.Compare(due.since)) < 0) {
			due = &d
		}
	}
	known, warm := q.warm(cmp.Or(job.Member, job.Model))
	if due != nil && due.model != job.Model && !q.hasTurn(job.Model) {
		return "Waiting for " + q.modelName(due.model) + " to load", ""
	}
	other := q.otherModel(job, ownWork(job))
	if !known || warm || other == "" {
		if !q.overdue(job.ID) {
			delete(q.deferred, job.ID)
		} else if !q.hasTurn(job.Model) {
			q.turn = turn{job.Model, time.Now()}
			q.turns[job.AccountID] = q.turn.since
		}
		return "", ""
	}
	if _, ok := q.deferred[job.ID]; !ok {
		q.deferred[job.ID] = deferral{time.Now(), ownWork(job), job.AccountID, job.Model}
	}
	return "Waiting for " + q.modelName(other) + " to finish", other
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
		progress, sent := r.job.Progress, r.sent
		r.mu.Unlock()
		if progress <= 0 || sent.IsZero() {
			return ""
		}
		left = max(left, time.Since(sent)*time.Duration(100-progress)/time.Duration(progress))
	}
	switch {
	case len(runs) == 0:
		return ""
	case left < time.Minute:
		return ", under a minute"
	}
	return fmt.Sprintf(", about %d min", int(left.Round(time.Minute)/time.Minute))
}

// modelName is a model as Studio names it everywhere; q.mu is held.
func (q *Queue) modelName(model string) string {
	var card radiance.Model
	if q.view != nil {
		card = q.view.cards[model]
	}
	return radiance.NameOfCard(q.ctx, q.db, model, card)
}

// showWait shows on a waiting job why it waits unless it already does. Callers must not hold q.mu.
func (q *Queue) showWait(job store.Job, why string) {
	if job.Waiting == why {
		return
	}
	job.Waiting = why
	if err := q.update(&run{job: job}, job, "job.progress"); err != nil {
		slog.Warn("show why a job waits", "job", job.ID, "error", err)
	}
}

// pruneDeferred forgets deferrals of jobs that no longer wait to be released, except an overdue
// load Radiance is running: of every account when account is 0, else of that account's.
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
}
