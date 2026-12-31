package queue

import (
	"cmp"
	"context"
	"log/slog"
	"maps"
	"slices"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// typicalImage is how many seconds an image is taken to need before its model has made any.
const typicalImage = 10

// SetGPUUse sets radiance.gpu-use, how Studio shares Radiance's cards; it applies to the work
// released next, never to a job already running.
func (q *Queue) SetGPUUse(use string) {
	q.mu.Lock()
	q.gpuUse = use
	q.mu.Unlock()
}

// sideBySide reports whether job runs on one card beside text: its own Speed, else
// radiance.gpu-use, else Automatic's choice, which goes by who asked: a person's work gets both
// cards, unless one spares open text (member), and background work one. A video always gets both. q.mu
// is held.
func (q *Queue) sideBySide(job jobs.Job) bool {
	if job.Kind == "video" {
		return false
	}
	switch cmp.Or(job.Speed, q.gpuUse) {
	case jobs.SpeedSide:
		return true
	case jobs.SpeedFull:
		return false
	}
	return job.Background()
}

// members are a pool's one-card and two-card members, both empty unless model is a pool with one
// of each that a request may name in its place: Radiance fills in a pool's request defaults only for a
// request naming the pool, so one whose defaults differ from either member's is left to Radiance to
// route. q.mu is held.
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
	pool := q.view.cards[model]
	if one == "" || two == "" || !pool.SharesDefaults(q.view.cards[one]) || !pool.SharesDefaults(q.view.cards[two]) {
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
// Radiance. Automatic moves a person's image to the one-card member while text holds a card, if that
// member can make it and spares the text (sparesText), and keeps background work on the member already
// resident while the images its group has waiting would finish before the other one loads, so the
// cards don't change over for a few. A member that can't load (down) gives way to a working one that
// can make the job. q.mu is held.
func (q *Queue) member(job jobs.Job, waiting int, typical float64) (string, bool) {
	side := q.sideBySide(job)
	one, two := q.members(job.Model)
	if one == "" {
		return "", side
	}
	if !side && !job.Background() && q.automatic(job) && q.textHoldsCard() && q.sparesText(one, two) && makes(q.view.cards[one], job) {
		side = true
	}
	want, other := two, one
	if side {
		want, other = one, two
	}
	if q.keepsWarm(job) {
		_, wantWarm := q.warm(want)
		_, otherWarm := q.warm(other)
		if otherWarm && !wantWarm && float64(waiting)*typical < q.loadSeconds(want) {
			want, side = other, other == one
		}
	}
	if q.down(want) {
		job.Member = want
		if id := q.sibling(job); id != "" {
			return id, q.fleetRow(id).TP == 1
		}
	}
	return want, side
}

// memberRest is how long a pool's member whose load failed is passed over before a job tries it
// again: Radiance keeps saying it failed until something asks for it.
const memberRest = 30 * time.Minute

// fleetRow is a model's row in Radiance's fleet as last read, empty while there is none; q.mu is held.
func (q *Queue) fleetRow(id string) radiance.FleetModel {
	if q.view != nil {
		for _, m := range q.view.fleet.Models {
			if m.ID == id && !m.Adapter {
				return m
			}
		}
	}
	return radiance.FleetModel{}
}

// down reports whether a pool's member can't be counted on to load: it is paused, or its load failed
// within memberRest and it hasn't opened since. q.mu is held.
func (q *Queue) down(id string) bool {
	row := q.fleetRow(id)
	if fleet.Resident(row) {
		return false
	}
	if _, paused := q.paused[id]; paused {
		return true
	}
	if at, seen := q.failedAt[id]; seen {
		return time.Since(at) < memberRest
	}
	return row.State == "failed"
}

// noteFailed records when the members Radiance's fleet shows failed were first seen so, and forgets
// those that have opened since; q.mu is held.
func (q *Queue) noteFailed(fleet radiance.Fleet) {
	for _, m := range fleet.Models {
		_, seen := q.failedAt[m.ID]
		switch {
		case m.Adapter:
		case m.State == "failed" && !seen:
			q.markFailed(m.ID)
		case m.State == "resident" || m.State == "parked":
			delete(q.failedAt, m.ID)
		}
	}
}

func (q *Queue) markFailed(id string) {
	if q.failedAt == nil {
		q.failedAt = map[string]time.Time{}
	}
	q.failedAt[id] = time.Now()
}

// sibling is a working member of job's pool, other than the one it names, that can make it, a
// resident one first; empty for none. q.mu is held.
func (q *Queue) sibling(job jobs.Job) string {
	if q.view == nil {
		return ""
	}
	found := ""
	pool := q.view.cards[job.Model]
	for _, id := range pool.Pool {
		row, card := q.fleetRow(id), q.view.cards[id]
		if id == job.Member || row.ID == "" || q.down(id) || !makes(card, job) || job.Kind == "video" && !makesVideos(card, pool) {
			continue
		}
		if fleet.Resident(row) {
			return id
		}
		found = cmp.Or(found, id)
	}
	return found
}

// makesVideos reports whether a pool's member can make every video its pool's card offers, which is
// what a job was admitted by.
func makesVideos(card, pool radiance.Model) bool {
	if !card.Stated() {
		return true
	}
	c, p := card.Capabilities, pool.Capabilities
	return c.Video && c.VideoMaxFrames >= p.VideoMaxFrames && c.VideoMaxLongFrames >= p.VideoMaxLongFrames &&
		capability.VideoInputsOf(card) == capability.VideoInputsOf(pool)
}

// keepsWarm reports whether job is a background image Automatic places, which may stay on the member
// already resident; q.mu is held.
func (q *Queue) keepsWarm(job jobs.Job) bool {
	return job.Background() && q.automatic(job)
}

// automatic reports whether Automatic decides how many cards job gets: an image with no Speed of its
// own under GPU Use Automatic. q.mu is held.
func (q *Queue) automatic(job jobs.Job) bool {
	return job.Kind != "video" && job.Speed == "" && cmp.Or(q.gpuUse, config.GPUAutomatic) == config.GPUAutomatic
}

// textHoldsCard reports whether a text or speech model, Studio's or another app's, is open or
// opening on one card, answering or not: a two-card image model may push it out. One across every
// card leaves none free, and one on the separate text server holds none of these cards. q.mu is held.
func (q *Queue) textHoldsCard() bool {
	return slices.ContainsFunc(q.view.fleet.Models, q.holdsCard)
}

// holdsCard is textHoldsCard of one model; q.mu is held.
func (q *Queue) holdsCard(m radiance.FleetModel) bool {
	c := q.view.cards[m.ID].Capabilities
	return !m.Adapter && !m.TextServer && m.TP <= 1 && (fleet.Resident(m) || m.State == "loading") &&
		(c.Chat || c.AudioInput || c.AudioKind == "speech")
}

// sparesText reports whether an image has reason to run on a pool's one-card member while text holds
// a card: the two-card member may push the text out, and the one-card member isn't known to. Radiance
// states a model's memory only once it has loaded, and its cards only while it is resident or parked,
// so what isn't known counts in the one-card member's favour. q.mu is held.
func (q *Queue) sparesText(one, two string) bool {
	if fits, known := q.besideText(two); known && fits {
		return false
	}
	fits, known := q.besideText(one)
	return fits || !known
}

// cardHeadroom is what Radiance leaves free on each card unless configured otherwise.
const cardHeadroom = 96 << 20

// besideText reports whether a model fits beside the text holding a card once every other model
// that may leave has made way, on its own cards where Radiance states them, and whether enough is
// known to tell. q.mu is held.
func (q *Queue) besideText(id string) (fits, known bool) {
	model := q.fleetRow(id)
	if model.Charge == 0 || len(q.view.fleet.Cards) == 0 {
		return false, false
	}
	room := map[int]int64{}
	for _, c := range q.view.fleet.Cards {
		room[c.Card] = c.FreeBytes - cardHeadroom
	}
	for _, m := range q.view.fleet.Models {
		if m.Adapter || m.TextServer {
			continue
		}
		text := q.holdsCard(m)
		if text && m.State == "loading" && m.Charge == 0 {
			return false, false
		}
		for card := range room {
			held := m.VRAMByCard[strconv.Itoa(card)]
			switch {
			case !text && (!m.Pinned || m.ID == id):
				room[card] += held
			// Text still opening takes the rest of its memory, on any card until it has some on one.
			case text && m.State == "loading" && (held > 0 || len(m.VRAMByCard) == 0):
				room[card] -= max(m.Charge-held, 0)
			}
		}
	}
	free := 0
	for card, bytes := range room {
		if bytes >= model.Charge && (len(model.Cards) == 0 || slices.Contains(model.Cards, card)) {
			free++
		}
	}
	return free >= max(model.TP, 1), true
}

// makes reports whether a pool's member can make an image job: a pool's card states its widest
// member's limits, and Radiance refuses a job past those of the member it names. A limit the card
// doesn't state holds nothing back. Of a video's it reads only the LoRAs (makesVideos).
func makes(card radiance.Model, job jobs.Job) bool {
	asked, c := job.RequestSummary, card.Capabilities
	if job.Kind == "image" && card.Stated() && !c.Image && !c.ImageEdit {
		return false
	}
	if asked == nil {
		return true
	}
	if job.Kind == "video" {
		return len(asked.Loras) == 0 || !card.NoLoRAs()
	}
	if n := len(asked.References); n > 0 && card.Stated() && (!c.ImageEdit || c.ImageMaxRefs > 0 && n > int(c.ImageMaxRefs)) {
		return false
	}
	if asked.Size != nil && c.ImageMaxPixels > 0 {
		if width, height := radiance.Size(*asked.Size); width*height > c.ImageMaxPixels {
			return false
		}
	}
	return len(asked.Loras) == 0 || !card.NoLoRAs()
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
	for _, m := range fleet.Rows(q.view.fleet, q.view.cards, model) {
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
func (q *Queue) placements(ctx context.Context, jobs []jobs.Job) []placement {
	// Only work that may keep a resident member needs its group's waiting images and their pace.
	groups := map[int64][]int64{}
	typical := map[string]float64{}
	q.mu.Lock()
	for _, job := range jobs {
		if one, _ := q.members(job.Model); one == "" || !q.keepsWarm(job) {
			continue
		}
		if !slices.Contains(groups[job.AccountID], job.GroupID) {
			groups[job.AccountID] = append(groups[job.AccountID], job.GroupID)
		}
		typical[job.Model] = typicalImage
	}
	q.mu.Unlock()
	waiting := map[int64]int{}
	for account, ids := range groups {
		found, err := q.db.Jobs.GroupWaiting(ctx, account, ids)
		if err != nil {
			slog.Warn("count a group's waiting images", "account", account, "error", err)
		}
		maps.Copy(waiting, found)
	}
	for model := range typical {
		if ms, err := q.db.Statistics.TypicalTime(ctx, model); err == nil && ms > 0 {
			typical[model] = ms / 1000
		}
	}
	placed := make([]placement, len(jobs))
	q.mu.Lock()
	defer q.mu.Unlock()
	for i, job := range jobs {
		placed[i].member, placed[i].side = q.member(job, waiting[job.GroupID], typical[job.Model])
	}
	return placed
}

// place names the pool member a waiting image or video job would run on and says whether it runs
// side by side, which text follows once it starts (TextMember). Callers must not hold q.mu.
func (q *Queue) place(job jobs.Job) (jobs.Job, bool) {
	placed := q.placements(q.ctx, []jobs.Job{job})[0]
	job.Member = placed.member
	job.SideBySide = placed.side && placed.member != ""
	return job, placed.side
}

// Annotate adds what only the queue knows to jobs as they are shown: which run on one card beside
// local text, and about how long the run that a job waits for has left.
func (q *Queue) Annotate(ctx context.Context, listed []jobs.Job) {
	var at []int
	var queued []jobs.Job
	for i, job := range listed {
		if !paced(job) || (job.Status != "queued" && job.Status != "running" && job.Status != "cancelling") {
			continue
		}
		if r := q.activeRun(job.ID); r != nil {
			r.mu.Lock()
			listed[i].SideBySide = r.job.SideBySide
			r.mu.Unlock()
		} else if job.Status == "queued" {
			at, queued = append(at, i), append(queued, job)
			listed[i].Waiting += q.waitLeft(job)
		}
	}
	if len(queued) == 0 {
		return
	}
	for i, placed := range q.placements(ctx, queued) {
		listed[at[i]].SideBySide = placed.side && placed.member != ""
	}
}

// TextMember is the member a text request for model names while Studio runs text and images side
// by side, so text keeps to its own card; else model, leaving the choice to Radiance.
func (q *Queue) TextMember(ctx context.Context, model string) string {
	q.ensureFleet(ctx)
	q.mu.Lock()
	defer q.mu.Unlock()
	// Images run side by side while one runs that way or did within a minute, between a batch's jobs.
	images := q.side && (time.Since(q.placed) < time.Minute || slices.ContainsFunc(slices.Collect(maps.Values(q.active)), func(r *run) bool { return r.paced }))
	side := q.gpuUse == config.GPUSideBySide || images && q.gpuUse != config.GPUFullSpeed
	if one, _ := q.members(model); side && one != "" && !q.down(one) {
		return one
	}
	return model
}

// SetGroupSpeed sets the Speed of one group's jobs that wait unsent, a job alone being its own
// group; a running job keeps how it runs.
func (q *Queue) SetGroupSpeed(ctx context.Context, account, group int64, speed string) ([]jobs.Job, error) {
	q.creating.Lock()
	listed, err := q.db.Jobs.SetGroupSpeed(ctx, account, group, speed)
	q.creating.Unlock()
	if err != nil {
		return nil, err
	}
	q.Annotate(ctx, listed)
	for _, job := range listed {
		jobs.JobProgress.Publish(q.hub.Publish, account, job)
	}
	return listed, nil
}

// warmAhead preloads a waiting job's model while its request is rewritten, but for Dream's.
func (q *Queue) warmAhead(job jobs.Job) {
	if !job.Background() && paced(job) {
		placed, _ := q.place(job)
		q.Preload(q.ctx, cmp.Or(placed.Member, placed.Model))
	}
}

const preloadCooldown = 15 * time.Second

// PreloadProvider is a provider that asks Radiance to load a model, or to read its fleet afresh.
type PreloadProvider interface {
	Preload(context.Context, string) error
	InvalidateFleet()
}

// HoldProvider is a provider that says why Radiance holds a model's requests, as fleet.HoldReason does.
type HoldProvider interface {
	HoldReason(model string) func(context.Context) (why, failure string)
}

// holdReason is fleet.HoldReason for model on the queue's own Radiance, nil without one.
func (q *Queue) holdReason(model string) func(context.Context) (why, failure string) {
	for _, provider := range q.providers {
		if p, ok := provider.(HoldProvider); ok {
			return p.HoldReason(model)
		}
	}
	return nil
}

func (q *Queue) invalidateFleet() {
	for _, provider := range q.providers {
		if fp, ok := provider.(PreloadProvider); ok {
			fp.InvalidateFleet()
			return
		}
	}
}

// Preload asks Radiance to start loading model asynchronously (wait=0) when it is cold or parked
// and doing so will not evict or contend with active work: no model on its server is busy, and
// either free VRAM fits it or no paced GPU job is active.
func (q *Queue) Preload(ctx context.Context, model string) {
	if q == nil || model == "" || modelnames.IsCloud(model) {
		return
	}
	var preloader PreloadProvider
	for _, provider := range q.providers {
		if fp, ok := provider.(PreloadProvider); ok {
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
	if q.draining || q.holdsDream() && radiance.InBackground(ctx) || q.view == nil || time.Since(q.view.at) > fleetStale {
		q.mu.Unlock()
		return
	}
	target := model
	if card := q.view.cards[model]; card.Virtual && len(card.Pool) > 0 {
		// The member its next job will name, or else the one Radiance would route it to, so that job
		// finds it loaded.
		next := jobs.Job{Kind: "image", Model: model}
		if card.Capabilities.Video {
			next.Kind = "video"
		}
		if radiance.InBackground(ctx) {
			next.Origin = provenance.UpgradeOrigin.Kind
		}
		member, _ := q.member(next, 1, typicalImage)
		target = cmp.Or(member, card.RoutesTo, q.fitting(model), card.Pool[0])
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
		if err := preloader.Preload(pctx, target); err != nil && q.ctx.Err() == nil {
			slog.Debug("Preload model skipped", "model", target, "error", err)
		}
	})
}
