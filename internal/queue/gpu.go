package queue

import (
	"cmp"
	"context"
	"log/slog"
	"maps"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// largeBatch is how many images a group asks for before Automatic runs it side by side: a few
// someone waits for get both cards, a batch shares them with text.
const largeBatch = 8

// SetGPUUse sets radiance.gpu-use, how Studio shares Radiance's cards; it applies to the work
// released next, never to a job already running.
func (q *Queue) SetGPUUse(use string) {
	q.mu.Lock()
	q.gpuUse = use
	q.mu.Unlock()
}

// sideBySide reports whether job runs on one card beside text: its own Speed, else
// radiance.gpu-use, else Automatic's choice. Automatic gives a video and a few images someone
// waits for both cards, and runs Dream's work, a large batch and images beside busy text side by
// side. images is how many its group asks for. q.mu is held.
func (q *Queue) sideBySide(job store.Job, images int) bool {
	if job.Kind == "video" {
		return false
	}
	switch cmp.Or(job.Speed, q.gpuUse) {
	case store.SpeedSide:
		return true
	case store.SpeedFull:
		return false
	}
	return job.Background() || images >= largeBatch || q.textBusy()
}

// textBusy reports whether a Radiance text model is answering or has requests waiting; q.mu is
// held.
func (q *Queue) textBusy() bool {
	if q.view == nil || time.Since(q.view.at) > fleetStale {
		return false
	}
	return slices.ContainsFunc(q.view.fleet.Models, func(m radiance.FleetModel) bool {
		return !m.Adapter && q.view.cards[m.ID].Capabilities.Chat && (m.InFlight > 0 || m.Waiting > 0)
	})
}

// members are a pool's one-card and two-card members, both empty unless model is a pool with one
// of each; q.mu is held.
func (q *Queue) members(model string) (one, two string) {
	if q.view == nil || time.Since(q.view.at) > fleetStale {
		return "", ""
	}
	for _, id := range q.view.cards[model].Pool {
		i := slices.IndexFunc(q.view.fleet.Models, func(m radiance.FleetModel) bool { return m.ID == id })
		switch {
		case i < 0:
		case q.view.fleet.Models[i].TP == 1:
			one = cmp.Or(one, id)
		case q.view.fleet.Models[i].TP > 1:
			two = cmp.Or(two, id)
		}
	}
	if one == "" || two == "" {
		return "", ""
	}
	return one, two
}

// TwoWays reports whether model runs both on one card and across two, so a person may choose its
// Speed.
func (q *Queue) TwoWays(model string) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	one, _ := q.members(model)
	return one != ""
}

// member is the pool member job names under the layout it runs in, empty to leave the choice to
// Radiance. Automatic keeps the member already resident while the work waiting for it would
// finish before the other one loads, so the cards don't change over for a few images. images is
// how many its group asks for and waiting how many of them wait. q.mu is held.
func (q *Queue) member(job store.Job, images, waiting int, typical float64) (string, bool) {
	side := q.sideBySide(job, images)
	one, two := q.members(job.Model)
	if one == "" {
		return "", side
	}
	want, other := two, one
	if side {
		want, other = one, two
	}
	if job.Speed == "" && cmp.Or(q.gpuUse, config.GPUAutomatic) == config.GPUAutomatic {
		_, wantWarm := q.warm(want)
		_, otherWarm := q.warm(other)
		if otherWarm && !wantWarm && float64(waiting)*typical < q.loadSeconds(want) {
			return other, other == one
		}
	}
	return want, side
}

// loadSeconds is how long Radiance last took to load model, or a typical load of 20 s before it
// has.
func (q *Queue) loadSeconds(model string) float64 {
	for _, m := range q.view.fleet.Models {
		if m.ID == model && m.LoadSeconds > 0 {
			return m.LoadSeconds
		}
	}
	return 20
}

// LoadTime is how long Radiance last took to load model, the slowest of a pool's members, or 0
// before it has.
func (q *Queue) LoadTime(model string) time.Duration {
	if q == nil {
		return 0
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.view == nil {
		return 0
	}
	var seconds float64
	for _, m := range modelRows(q.view.fleet, q.view.cards, model) {
		seconds = max(seconds, m.LoadSeconds)
	}
	return time.Duration(seconds * float64(time.Second))
}

// placement is the pool member a job would run on, empty to leave the choice to Radiance, and
// whether it runs side by side with text.
type placement struct {
	member string
	side   bool
}

// placements is where each waiting image or video job would run. Callers must not hold q.mu.
func (q *Queue) placements(ctx context.Context, jobs []store.Job) []placement {
	// Only Automatic counts a group's images, and only a pool's how long each takes.
	groups := map[int64][]int64{}
	typical := map[string]float64{}
	q.mu.Lock()
	for _, job := range jobs {
		if job.Speed != "" || cmp.Or(q.gpuUse, config.GPUAutomatic) != config.GPUAutomatic {
			continue
		}
		if !slices.Contains(groups[job.AccountID], job.GroupID) {
			groups[job.AccountID] = append(groups[job.AccountID], job.GroupID)
		}
		if one, _ := q.members(job.Model); one != "" {
			typical[job.Model] = 10
		}
	}
	q.mu.Unlock()
	counts := map[int64]store.GroupCount{}
	for account, ids := range groups {
		found, err := q.db.GroupImages(ctx, account, ids)
		if err != nil {
			slog.Warn("count a group's images", "account", account, "error", err)
		}
		maps.Copy(counts, found)
	}
	for model := range typical {
		if ms, err := q.db.TypicalTime(ctx, model); err == nil && ms > 0 {
			typical[model] = ms / 1000
		}
	}
	placed := make([]placement, len(jobs))
	q.mu.Lock()
	defer q.mu.Unlock()
	for i, job := range jobs {
		count := counts[job.GroupID]
		placed[i].member, placed[i].side = q.member(job, count.All, count.Waiting, typical[job.Model])
	}
	return placed
}

// place names the pool member a waiting image or video job would run on and says whether it runs
// side by side, which text follows once it starts (TextMember). Callers must not hold q.mu.
func (q *Queue) place(job store.Job) (store.Job, bool) {
	placed := q.placements(q.ctx, []store.Job{job})[0]
	job.Member = placed.member
	job.SideBySide = placed.side && placed.member != ""
	return job, placed.side
}

// Annotate adds what only the queue knows to jobs as they are shown: which run on one card beside
// local text, and about how long the run that a job waits for has left.
func (q *Queue) Annotate(ctx context.Context, jobs []store.Job) {
	var at []int
	var queued []store.Job
	for i, job := range jobs {
		if !paced(job) || (job.Status != "queued" && job.Status != "running" && job.Status != "cancelling") {
			continue
		}
		if r := q.activeRun(job.ID); r != nil {
			r.mu.Lock()
			jobs[i].SideBySide = r.job.SideBySide
			r.mu.Unlock()
		} else if job.Status == "queued" {
			at, queued = append(at, i), append(queued, job)
			jobs[i].Waiting += q.waitLeft(job)
		}
	}
	if len(queued) == 0 {
		return
	}
	for i, placed := range q.placements(ctx, queued) {
		jobs[at[i]].SideBySide = placed.side && placed.member != ""
	}
}

// textMember is the member a text request for model names while Studio runs text and images side
// by side, so text keeps to its own card; else model, leaving the choice to Radiance.
func (q *Queue) textMember(ctx context.Context, model string) string {
	q.ensureFleet(ctx)
	q.mu.Lock()
	defer q.mu.Unlock()
	// Images run side by side while one runs that way or did within a minute, between a batch's jobs.
	images := q.side && (time.Since(q.placed) < time.Minute || slices.ContainsFunc(slices.Collect(maps.Values(q.active)), func(r *run) bool { return r.paced }))
	side := q.gpuUse == config.GPUSideBySide || images && q.gpuUse != config.GPUFullSpeed
	if one, _ := q.members(model); side && one != "" {
		return one
	}
	return model
}

// SetGroupSpeed sets the Speed of one group's jobs that wait unsent, a job alone being its own
// group; a running job keeps how it runs.
func (q *Queue) SetGroupSpeed(ctx context.Context, account, group int64, speed string) ([]store.Job, error) {
	q.creating.Lock()
	jobs, err := q.db.SetGroupSpeed(ctx, account, group, speed)
	q.creating.Unlock()
	if err != nil {
		return nil, err
	}
	q.Annotate(ctx, jobs)
	for _, job := range jobs {
		store.JobProgress.Publish(q.hub.Publish, account, job)
	}
	return jobs, nil
}

const preloadCooldown = 15 * time.Second

type fleetPreloader interface {
	preload(context.Context, string) error
	invalidateFleet()
}

func (q *Queue) invalidateFleet() {
	for _, provider := range q.providers {
		if fp, ok := provider.(fleetPreloader); ok {
			fp.invalidateFleet()
			return
		}
	}
}

// Preload asks Radiance to start loading model asynchronously (wait=0) when it is cold or parked
// and doing so will not evict or contend with active work: no model on its server is busy, and
// either free VRAM fits it or no paced GPU job is active.
func (q *Queue) Preload(ctx context.Context, model string) {
	if q == nil || model == "" || radiance.CloudModel(model) {
		return
	}
	var preloader fleetPreloader
	for _, provider := range q.providers {
		if fp, ok := provider.(fleetPreloader); ok {
			preloader = fp
			break
		}
	}
	if preloader == nil {
		return
	}
	q.ensureFleet(ctx)
	q.mu.Lock()
	// While text or Upkeep holds Dream's next run, loading its model would take theirs away.
	if q.draining || q.textHolds > 0 && radiance.InBackground(ctx) || q.view == nil || time.Since(q.view.at) > fleetStale {
		q.mu.Unlock()
		return
	}
	target := model
	if card := q.view.cards[model]; card.Virtual && len(card.Pool) > 0 {
		if fits := q.fitting(model); fits != "" {
			target = fits
		} else if one, two := q.members(model); one != "" {
			if q.gpuUse == config.GPUSideBySide {
				target = one
			} else {
				target = two
			}
		} else {
			target = card.Pool[0]
		}
	}
	if time.Since(q.preloaded[target]) < preloadCooldown {
		q.mu.Unlock()
		return
	}
	var row *radiance.FleetModel
	for i := range q.view.fleet.Models {
		m := &q.view.fleet.Models[i]
		if !m.Adapter && m.ID == target {
			row = m
			break
		}
	}
	if row == nil || (row.State != "cold" && row.State != "parked") {
		q.mu.Unlock()
		return
	}
	for _, m := range q.view.fleet.Models {
		if !m.Adapter && m.TextServer == row.TextServer && (m.InFlight > 0 || m.Waiting > 0 || m.State == "loading") {
			q.mu.Unlock()
			return
		}
	}
	fits := !row.TextServer && q.view.fleet.Fits(target)
	pacedActive := slices.ContainsFunc(slices.Collect(maps.Values(q.active)), func(r *run) bool { return r.paced })
	if !fits && pacedActive {
		q.mu.Unlock()
		return
	}
	if q.preloaded == nil {
		q.preloaded = map[string]time.Time{}
	}
	q.preloaded[target] = time.Now()
	q.mu.Unlock()
	q.wg.Go(func() {
		pctx, cancel := context.WithTimeout(q.ctx, 15*time.Second)
		defer cancel()
		if err := preloader.preload(pctx, target); err != nil && q.ctx.Err() == nil {
			slog.Debug("Preload model skipped", "model", target, "error", err)
		}
	})
}
