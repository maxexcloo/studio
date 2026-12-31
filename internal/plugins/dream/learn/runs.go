package learn

import (
	"cmp"
	"context"
	"database/sql"
	"log/slog"
	"math"
	"time"
)

// Dream makes its Radiance cards of a kind in runs on one model, long enough that loading it takes
// at most a third as long as making them, between ShortestRun and longestRun cards, so that no model
// has the deck to itself; a clip takes so long that one may be a run of its own. Until Radiance has
// loaded the model, or Studio has timed enough of its jobs, a load is taken as usualLoad, an image as
// usualImage and a clip as usualVideo.
const (
	ShortestRun     = 2
	shortestClipRun = 1
	longestRun      = 4
	usualLoad       = 25 * time.Second
	usualImage      = 10 * time.Second
	usualVideo      = 20 * time.Minute
)

// RunLength is how many cards of a kind make a run on a model that takes load to load and each to
// make one, zero for unknown.
func RunLength(kind string, load, each time.Duration) int {
	usual, shortest := usualImage, ShortestRun
	if kind == "video" {
		usual, shortest = usualVideo, shortestClipRun
	}
	n := math.Ceil(3 * float64(cmp.Or(load, usualLoad)) / float64(cmp.Or(each, usual)))
	return int(min(max(n, float64(shortest)), longestRun))
}

// RunLength is how many cards of a kind make a run on model, as measured.
func (s *Service) RunLength(ctx context.Context, kind, model string) int {
	each, err := s.Store.Statistics.TypicalTime(ctx, model)
	if err != nil && ctx.Err() == nil {
		slog.Warn("read how long a Dream model takes", "model", model, "error", err)
	}
	return RunLength(kind, s.Queue.LoadTime(model), time.Duration(each*float64(time.Millisecond)))
}

// Run is Dream's latest Radiance cards of one kind on one model in a row: their kind and model, how
// many, and how many make a whole run on that model.
type Run struct {
	Kind, model   string
	Length, Whole int
}

// Continues reports whether the run is of kind and hasn't made a whole run's cards. One as long as
// ReadRun looks back has.
func (r Run) Continues(kind string) bool {
	return r.Kind == kind && r.Length < runLimit && r.Whole > 0 && r.Length%r.Whole != 0
}

// KeepRun has m stay on an unfinished run's model.
func (s *Service) KeepRun(ctx context.Context, tx *sql.Tx, account int64, kind string, m *Mix) error {
	r, err := s.ReadRun(ctx, tx, account)
	if err == nil && r.Continues(kind) {
		m.Keep = r.model
	}
	return err
}

// runLimit bounds how far back ReadRun looks.
const runLimit = 64

// ReadRun reads the run of Dream's latest Radiance cards, newest first by their latest job.
func (s *Service) ReadRun(ctx context.Context, tx *sql.Tx, account int64) (Run, error) {
	rows, err := tx.QueryContext(ctx, `SELECT c.kind,j.model,max(j.id) FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id
		JOIN jobs j ON j.id=d.job_id WHERE c.account_id=? AND c.source!='character' AND j.provider='radiance' GROUP BY c.id ORDER BY 3 DESC LIMIT ?`, account, runLimit)
	if err != nil {
		return Run{}, err
	}
	defer rows.Close()
	var r Run
	for rows.Next() {
		var kind, model string
		var job int64
		if err := rows.Scan(&kind, &model, &job); err != nil {
			return r, err
		}
		if r.Length > 0 && (kind != r.Kind || model != r.model) {
			break
		}
		if r.Length == 0 {
			r.Kind, r.model = kind, model
		}
		r.Length++
	}
	if err := rows.Err(); err != nil || r.Length == 0 {
		return r, err
	}
	r.Whole = s.RunLength(ctx, r.Kind, r.model)
	return r, nil
}
