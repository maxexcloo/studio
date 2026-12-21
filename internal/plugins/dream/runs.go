package dream

import (
	"context"
	"database/sql"
	"time"
)

// Dream makes its Radiance cards of a kind in runs on one model, as each model switch costs about
// 25 s of load: an image takes seconds and a clip 20 minutes or more, so images run longer.
const (
	imageRun = 8
	videoRun = 2
)

// runLength is how many cards of a kind make a run.
func runLength(kind string) int {
	if kind == "video" {
		return videoRun
	}
	return imageRun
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

// run is Dream's latest Radiance cards of one kind in a row: their kind, the newest one's model
// and how many.
type run struct {
	kind, model string
	length      int
}

// continues reports whether the run is of kind and hasn't made a whole run's cards.
func (r run) continues(kind string) bool { return r.kind == kind && r.length%runLength(kind) != 0 }

// runLimit bounds how far back readRun looks, as a whole number of either kind's runs.
const runLimit = 8 * imageRun

// readRun reads the run of Dream's latest Radiance cards, newest first by their latest job.
func readRun(ctx context.Context, tx *sql.Tx, account int64) (run, error) {
	rows, err := tx.QueryContext(ctx, `SELECT c.kind,j.model,max(j.id) FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id
		JOIN jobs j ON j.id=d.job_id WHERE c.account_id=? AND j.provider='radiance' GROUP BY c.id ORDER BY 3 DESC LIMIT ?`, account, runLimit)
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
		if r.length > 0 && kind != r.kind {
			break
		}
		if r.length == 0 {
			r.kind, r.model = kind, model
		}
		r.length++
	}
	return r, rows.Err()
}
