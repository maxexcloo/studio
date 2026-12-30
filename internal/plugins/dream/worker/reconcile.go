package worker

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// reconcile settles each generating card whose jobs have ended: ready with a result, a comparison
// only with every side's, else failed. A comparison whose side ran on another model than it asked
// for, as the cloud's refusal moves it, is withdrawn: its sides would no longer differ as planned.
// A character is ready with all its pictures alone (characterStep makes them in turn).
//
// A step starts with it and a job's end runs it beside whatever the step does (JobFinished), one at a
// time for an account. What a step read may so have settled or run again since: each of its writes
// checks the card's status, and the day's and unseen limits, in its own transaction.
func (s *Service) reconcile(ctx context.Context, account int64) error {
	defer s.settle(account)()
	tried, err := s.rerun(ctx, account)
	if err != nil {
		return err
	}
	seen, _ := json.Marshal(tried)
	type change struct {
		ID      int64
		Status  string
		Project bool
	}
	var changes []change
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		// A member that failed since rerun looked waits for its next pass.
		rows, err := tx.QueryContext(ctx, `UPDATE dream_cards AS c
		  SET status=CASE WHEN c.source='comparison' AND EXISTS(SELECT 1 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
		      WHERE d.card_id=c.id AND d.active=1 AND j.fallback!='') THEN 'withdrawn'
		    WHEN NOT EXISTS(SELECT 1 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
		      WHERE d.card_id=c.id AND d.active=1 AND j.status!='done') THEN 'ready'
		    WHEN c.source!='comparison' AND EXISTS(SELECT 1 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
		      WHERE d.card_id=c.id AND d.active=1 AND j.status='done') THEN 'ready' ELSE 'failed' END,
		      error=coalesce((SELECT coalesce(nullif(j.error,''),'Dream generation was stopped')
		      FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
		      WHERE d.card_id=c.id AND d.active=1 AND j.status IN ('failed','cancelled') LIMIT 1),'')
		  WHERE c.account_id=?1 AND c.status='generating'
		    AND (c.source!='character' OR (SELECT count(DISTINCT d.label) FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
		        WHERE d.card_id=c.id AND d.active=1 AND j.status='done')=c.members)
		    AND NOT EXISTS (
		        SELECT 1 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
		        WHERE d.card_id=c.id AND d.active=1 AND (j.status IN ('queued','running','cancelling')
		          OR j.status='failed' AND j.temporary=1 AND d.rerun<iif(c.source='comparison',1,2) AND j.id NOT IN (SELECT value FROM json_each(?2))))
		  RETURNING id,status,project_id IS NOT NULL`, account, string(seen))
		if err != nil {
			return err
		}
		changes, err = database.Collect(rows, func(rows *sql.Rows) (change, error) {
			var c change
			err := rows.Scan(&c.ID, &c.Status, &c.Project)
			return c, err
		})
		return err
	})
	if err == nil {
		for _, c := range changes {
			plugin.DreamCardChanged.Publish(s.Publish, account, plugin.DreamCard{ID: c.ID, Status: c.Status})
			if c.Status == "ready" && s.Vision() != "" {
				s.Quality.Signal(account)
			}
		}
		if slices.ContainsFunc(changes, func(c change) bool { return c.Status == "withdrawn" }) {
			s.review.DiscardWithdrawn(ctx, account)
		}
	}
	return err
}

// settle takes the account's settling lock and returns what releases it. Nobody may hold the queue's
// locks or a transaction while asking for it, as reconcile takes both under it.
func (s *Service) settle(account int64) (release func()) {
	lock, _ := s.settling.LoadOrStore(account, new(sync.Mutex))
	lock.(*sync.Mutex).Lock()
	return lock.(*sync.Mutex).Unlock
}

// tellGenerating says a card just queued generates, unless its jobs ended and settled it first: said
// after it is ready, it would hide the card from the deck.
func (s *Service) tellGenerating(ctx context.Context, account, card int64) error {
	defer s.settle(account)()
	var generating bool
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM dream_cards WHERE id=? AND status='generating')", card).Scan(&generating)
	})
	if generating {
		plugin.DreamCardChanged.Publish(s.Publish, account, plugin.DreamCard{ID: card, Status: "generating"})
	}
	return err
}

// rerun runs each generating card's member that failed for a reason that may pass once more, in
// its place on the card, while Dream runs and today's allowance has room. One that fails again, or
// whose model couldn't load (radiance.LoadFailed), runs a last time on the closest working model
// Dream may use; a comparison's side keeps its model. While Dream is paused for every account none is
// tried, so its card waits rather than fails.
func (s *Service) rerun(ctx context.Context, account int64) (tried []int64, err error) {
	type member struct {
		Card, Job  int64
		Label      string
		Comparison bool
		Reruns     int
	}
	var failed []member
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT d.card_id,d.job_id,d.label,c.source='comparison',d.rerun FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
			JOIN dream_cards c ON c.id=d.card_id WHERE c.account_id=? AND c.status='generating' AND d.active=1 AND d.rerun<iif(c.source='comparison',1,2)
			AND j.status='failed' AND j.temporary=1 AND NOT `+jobs.DreamHeldSQL, account)
		if err != nil {
			return err
		}
		failed, err = database.Collect(rows, func(rows *sql.Rows) (member, error) {
			var m member
			err := rows.Scan(&m.Card, &m.Job, &m.Label, &m.Comparison, &m.Reruns)
			return m, err
		})
		return err
	})
	tried = make([]int64, len(failed))
	for i, m := range failed {
		tried[i] = m.Job
	}
	if err != nil || len(failed) == 0 {
		return tried, err
	}
	a, err := s.Store.Accounts.EnabledAccount(ctx, account)
	if errors.Is(err, sql.ErrNoRows) {
		return tried, nil
	}
	if err != nil {
		return tried, err
	}
	for _, m := range failed {
		old, err := s.Store.Jobs.JobRequest(ctx, account, m.Job)
		if err == nil {
			reruns := m.Reruns + 1
			if !m.Comparison && (m.Reruns > 0 || radiance.LoadFailed(old.Error)) {
				moved, ok := s.Queue.Closest(ctx, a, old, s.ModelsFor(ctx, old.Kind, provenance.ProviderRadiance))
				switch {
				case ok:
					// The switch is the member's last run.
					moved.ID, reruns = old.ID, 2
					old = moved
				case m.Reruns > 0:
					continue
				}
			}
			err = s.readmit(ctx, a, m.Card, m.Label, reruns, old)
		}
		if err != nil && ctx.Err() != nil {
			return tried, ctx.Err()
		}
		// A member Studio can't run again now stays failed with the card.
		if err != nil && !errors.Is(err, core.ErrConflict) {
			slog.Warn("Dream could not run a failed member again", "card", m.Card, "job", m.Job, "error", err)
		}
	}
	return tried, nil
}

// readmit queues a failed member's job again in its place on its card, as its reruns-th rerun.
func (s *Service) readmit(ctx context.Context, a accounts.Account, card int64, label string, reruns int, old jobs.Job) error {
	batch := []jobs.Job{{Kind: old.Kind, Provider: old.Provider, Model: old.Model, Request: old.Request, References: old.References,
		LoRATriggers: old.LoRATriggers, UpscaleAfter: old.UpscaleAfter, Enhance: old.Enhance, ResultTitle: old.ResultTitle, Fallback: old.Fallback, Characters: old.Characters, History: old.History.Before(), ParentID: old.ParentID, SetID: old.SetID,
		GroupID: old.GroupID, Origin: old.Origin, OriginRef: old.OriginRef, OriginDetail: old.OriginDetail, Action: old.Action}}
	return s.Queue.AdmitBatch(ctx, a, batch, func(ctx context.Context, tx *sql.Tx, jobs []jobs.Job) error {
		state, err := s.ReadState(ctx, tx, a)
		if err != nil {
			return err
		}
		allowed, err := s.Allowance(ctx, tx, a.ID, state.Effective, old.Kind, time.UnixMilli(jobs[0].CreatedAt))
		if err != nil {
			return err
		}
		if state.Stopped() || allowed.Available() == 0 {
			return core.ErrConflict
		}
		result, err := tx.ExecContext(ctx, `UPDATE dream_jobs SET active=0 WHERE job_id=? AND active=1
			AND (SELECT status FROM dream_cards WHERE id=?)='generating'`, old.ID, card)
		if err != nil {
			return err
		}
		if n, err := result.RowsAffected(); err != nil || n == 0 {
			return cmp.Or(err, core.ErrConflict)
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id,label,rerun) VALUES (?,?,?,?)", card, jobs[0].ID, label, reruns)
		return err
	})
}
