package dream

import (
	"cmp"
	"context"
	"database/sql"
	"log/slog"
	"math"
	"time"
)

// Dream makes its Radiance cards of a kind in runs on one model, long enough that loading it takes
// at most a third as long as making them, between shortestRun and longestRun cards; a clip takes so
// long that one may be a run of its own. Until Radiance
// has loaded the model, or Studio has timed enough of its jobs, a load is taken as usualLoad, an
// image as usualImage and a clip as usualVideo.
const (
	shortestRun     = 2
	shortestClipRun = 1
	longestRun      = 16
	usualLoad       = 25 * time.Second
	usualImage      = 10 * time.Second
	usualVideo      = 20 * time.Minute
)

// runLength is how many cards of a kind make a run on a model that takes load to load and each to
// make one, zero for unknown.
func runLength(kind string, load, each time.Duration) int {
	usual, shortest := usualImage, shortestRun
	if kind == "video" {
		usual, shortest = usualVideo, shortestClipRun
	}
	n := math.Ceil(3 * float64(cmp.Or(load, usualLoad)) / float64(cmp.Or(each, usual)))
	return int(min(max(n, float64(shortest)), longestRun))
}

// runLength is how many cards of a kind make a run on model, as measured.
func (s *service) runLength(ctx context.Context, kind, model string) int {
	each, err := s.Store.TypicalTime(ctx, model)
	if err != nil && ctx.Err() == nil {
		slog.Warn("read how long a Dream model takes", "model", model, "error", err)
	}
	return runLength(kind, s.Queue.LoadTime(model), time.Duration(each*float64(time.Millisecond)))
}

// writePhaseLimit bounds how long Dream writes a run of cards before making what it wrote, so a
// slow or failing writer never holds it.
const writePhaseLimit = 10 * time.Minute

// writePhase is an account's run of cards of a kind Dream writes before making any.
type writePhase struct {
	kind  string
	since time.Time
	done  bool
}

// writesRun reports whether Dream writes another card of kind before making any, written being
// how many of the kind wait and want how many make a run today. While a Radiance model writes for an account nobody is at, Dream
// writes a whole run first, so the writer and the image or video model aren't swapped for every
// card; a run ends once written, after writePhaseLimit or when the writer fails (endPhase), and
// the next starts once its cards are made.
func (s *service) writesRun(account int64, kind string, written, want int, now time.Time) bool {
	s.phasesMu.Lock()
	defer s.phasesMu.Unlock()
	if s.phases == nil {
		s.phases = map[int64]writePhase{}
	}
	p, ok := s.phases[account]
	if !ok || p.kind != kind || p.done && written == 0 {
		p = writePhase{kind: kind, since: now}
	}
	p.done = p.done || written >= want || now.Sub(p.since) >= writePhaseLimit
	s.phases[account] = p
	return !p.done
}

// endPhase ends an account's write phase, so Dream makes what it wrote.
func (s *service) endPhase(account int64) {
	s.phasesMu.Lock()
	defer s.phasesMu.Unlock()
	if p, ok := s.phases[account]; ok {
		p.done = true
		s.phases[account] = p
	}
}

// run is Dream's latest Radiance cards of one kind on one model in a row: their kind and model, how
// many, and how many make a whole run on that model.
type run struct {
	kind, model   string
	length, whole int
}

// continues reports whether the run is of kind and hasn't made a whole run's cards. One as long as
// readRun looks back has.
func (r run) continues(kind string) bool {
	return r.kind == kind && r.length < runLimit && r.whole > 0 && r.length%r.whole != 0
}

// keepRun has m stay on an unfinished run's model.
func (s *service) keepRun(ctx context.Context, tx *sql.Tx, account int64, kind string, m *mix) error {
	r, err := s.readRun(ctx, tx, account)
	if err == nil && r.continues(kind) {
		m.keep = r.model
	}
	return err
}

// runLimit bounds how far back readRun looks.
const runLimit = 64

// readRun reads the run of Dream's latest Radiance cards, newest first by their latest job.
func (s *service) readRun(ctx context.Context, tx *sql.Tx, account int64) (run, error) {
	rows, err := tx.QueryContext(ctx, `SELECT c.kind,j.model,max(j.id) FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id
		JOIN jobs j ON j.id=d.job_id WHERE c.account_id=? AND c.source!='character' AND j.provider='radiance' GROUP BY c.id ORDER BY 3 DESC LIMIT ?`, account, runLimit)
	if err != nil {
		return run{}, err
	}
	defer rows.Close()
	var r run
	for rows.Next() {
		var kind, model string
		var job int64
		if err := rows.Scan(&kind, &model, &job); err != nil {
			return r, err
		}
		if r.length > 0 && (kind != r.kind || model != r.model) {
			break
		}
		if r.length == 0 {
			r.kind, r.model = kind, model
		}
		r.length++
	}
	if err := rows.Err(); err != nil || r.length == 0 {
		return r, err
	}
	r.whole = s.runLength(ctx, r.kind, r.model)
	return r, nil
}
