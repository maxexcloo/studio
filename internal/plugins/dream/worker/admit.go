package worker

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/requests"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// admit queues a card's jobs and marks it generating, unless Dream's state changed, people asked
// for work on a model Dream would load, today's allowance or the card's lane is full meanwhile.
// Lane is the unseen limit of the card's kind, which a comparison replaces with its own.
func (s *Service) admit(ctx context.Context, a accounts.Account, version int64, pending wire.Card, batch []jobs.Job, lane int, resident map[string]bool) error {
	id := a.ID
	comparison := pending.Source == "comparison"
	if comparison {
		lane = core.ComparisonUnseen
	}
	err := s.Queue.AdmitBatch(ctx, a, batch, func(ctx context.Context, tx *sql.Tx, jobs []jobs.Job) error {
		stateNow, err := s.ReadState(ctx, tx, a)
		if err != nil {
			return err
		}
		if stateNow.Stopped() || stateNow.Version != version {
			return core.ErrConflict
		}
		// People may have asked for work since the snapshot, while ideas were written.
		if err := yields(ctx, tx, pending.Provider, jobs, resident); err != nil {
			return err
		}
		allowed, err := s.Allowance(ctx, tx, id, stateNow.Effective, pending.Kind, time.UnixMilli(jobs[0].CreatedAt))
		if err != nil {
			return err
		}
		if allowed.Available() < len(jobs) {
			return core.ErrQuota
		}
		var actual int64
		err = tx.QueryRowContext(ctx, `UPDATE dream_cards SET status='generating',error='' WHERE id=?1 AND account_id=?2
		    AND status='pending' AND (?3=0 OR (SELECT count(*) FROM dream_cards c WHERE c.account_id=?2 AND c.status='ready'
		    AND `+core.Apart+`=?4 AND (?4 OR c.kind=?5)) < ?3)
		    AND (NOT ?4 OR ?5!='video' OR (SELECT count(*) FROM dream_cards c WHERE c.account_id=?2 AND c.status='ready'
		    AND c.kind='video' AND `+core.Apart+`=1) < ?6) RETURNING id`, pending.ID, id, lane, comparison, pending.Kind, core.VideoComparisonUnseen).Scan(&actual)
		if errors.Is(err, sql.ErrNoRows) {
			return core.ErrConflict
		}
		if err != nil {
			return err
		}
		for i, job := range jobs {
			if _, err := tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id,label) VALUES (?,?,?)", actual, job.ID, requests.Labels(pending)[i]); err != nil {
				return err
			}
		}
		return nil
	})
	if errors.Is(err, core.ErrQuota) {
		return s.limited(ctx, id, version, tomorrow(time.Now()), "Daily Limit Reached")
	}
	// The next step reads people's work and waits for it.
	if errors.Is(err, errPeopleBusy) {
		s.Signal(id)
		return nil
	}
	// The next step reads what changed meanwhile.
	if errors.Is(err, core.ErrConflict) {
		s.Signal(id)
		return nil
	}
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return s.admissionFailed(ctx, id, pending.ID, err)
	}
	s.passed.Delete(kindOf{id, pending.Kind})
	// The next step fills another GPU or writes ahead.
	s.Signal(id)
	if err := s.tellGenerating(ctx, id, pending.ID); err != nil {
		return err
	}
	status := core.Learning
	if pending.Source == "explore" {
		status = core.Exploring
	}
	return s.transition(ctx, id, version, status, "", time.Time{})
}

// failCard fails one card that cannot be made, with its reason, and moves on to the next.
func (s *Service) failCard(ctx context.Context, account, id int64, message string) error {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE dream_cards SET status='failed',error=? WHERE id=? AND account_id=? AND status='pending'`, message, id, account)
		return err
	})
	if err == nil {
		plugin.DreamCardChanged.Publish(s.Publish, account, plugin.DreamCard{ID: id, Status: "failed", Error: message})
		s.Signal(account)
	}
	return err
}

// admissionAttempts is how often Dream tries to admit a card before failing it.
const admissionAttempts = 3

// admissionRefused reports whether an admission error is a permanent refusal of the card's request
// (such as an invalid prompt, admission guard refusal or disallowed access) rather than a
// transient store, network, model-availability or provider error.
func admissionRefused(err error) bool {
	_, feature := errors.AsType[accounts.FeatureError](err)
	return errors.Is(err, failures.ErrInvalidJob) || errors.Is(err, failures.ErrReference) ||
		errors.Is(err, accounts.ErrModelAccess) || errors.Is(err, accounts.ErrForbidden) ||
		errors.Is(err, radiance.ErrRefused) || errors.Is(err, safety.ErrRefused) || feature
}

// admissionFailed counts a failed admission against its card, failing the card after
// admissionAttempts; until then the scheduler retries with backoff. Permanent refusals withdraw
// the pending card immediately so Dream moves on to a fresh idea without cluttering the menu.
func (s *Service) admissionFailed(ctx context.Context, account, id int64, cause error) error {
	if admissionRefused(cause) {
		if err := s.Withdraw(ctx, account, "pending", []int64{id}); err != nil {
			return err
		}
		slog.Warn("Dream withdrew card refused by admission guard", "account", account, "card", id, "error", cause)
		s.Signal(account)
		return nil
	}
	var attempts int
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `UPDATE dream_cards SET attempts=attempts+1 WHERE id=? AND account_id=? RETURNING attempts`, id, account).Scan(&attempts)
	})
	if err != nil {
		return err
	}
	if attempts >= admissionAttempts {
		return s.failCard(ctx, account, id, "Studio could not admit this Dream card: "+cause.Error())
	}
	return cause
}
