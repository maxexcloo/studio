package queue

import (
	"cmp"
	"context"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

// affinityLimit is how long a job that needs its model loaded waits while Radiance runs another
// of Studio's models before it goes anyway, so no model's work starves.
var affinityLimit = 5 * time.Minute

// residentReader is a provider that reads which Radiance models are resident.
type residentReader interface {
	resident(context.Context) (map[string]bool, error)
}

// readResident records which Radiance models are resident when Radiance jobs wait, or nothing
// while that can't be read, which leaves every job free to load its model.
func (q *Queue) readResident(ctx context.Context, jobs []store.Job) {
	if !slices.ContainsFunc(jobs, paced) {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var resident map[string]bool
	for _, provider := range q.providers {
		if reader, ok := provider.(residentReader); ok {
			resident, _ = reader.resident(ctx)
			break
		}
	}
	q.mu.Lock()
	q.resident = resident
	q.mu.Unlock()
}

// byAffinity orders waiting jobs so those whose model is resident go before those that need a
// load, except a job that has waited affinityLimit for its load; Dream's still follow own work.
func (q *Queue) byAffinity(jobs []store.Job) []store.Job {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.resident == nil {
		return jobs
	}
	tier := func(job store.Job) int {
		since, deferred := q.deferred[job.ID]
		switch {
		case deferred && time.Since(since) >= affinityLimit:
			return 0
		case !paced(job) || q.resident[job.Model]:
			return 1
		}
		return 2
	}
	slices.SortStableFunc(jobs, func(a, b store.Job) int {
		return cmp.Or(boolOrder(a.Origin == "dream")-boolOrder(b.Origin == "dream"), tier(a)-tier(b))
	})
	return jobs
}

// waitsForLoad reports whether a job needs its model loaded while Radiance runs another of
// Studio's models, which the load would slow or evict; past affinityLimit it goes anyway. q.mu is held.
func (q *Queue) waitsForLoad(job store.Job) bool {
	if q.resident == nil || q.resident[job.Model] || !q.otherModelRuns(job) {
		delete(q.deferred, job.ID)
		return false
	}
	since, ok := q.deferred[job.ID]
	if !ok {
		q.deferred[job.ID] = time.Now()
		return true
	}
	if time.Since(since) < affinityLimit {
		return true
	}
	delete(q.deferred, job.ID)
	return false
}
