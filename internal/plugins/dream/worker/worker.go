// Package worker is Dream's loop: one step for one account at a time, from choosing a kind to admitting its jobs.
// Only settling the cards whose jobs have ended also runs beside a step (JobFinished).
package worker

import (
	"context"
	"database/sql"
	"log/slog"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
)

// Loop runs every account's steps until Studio stops.
func (s *Service) Loop(ctx context.Context) {
	s.Run(ctx, s.startup, s.step)
}

// Resumed wakes every account's Dream that its own pause doesn't stop, once an administrator resumes
// Dream for them all.
func (s *Service) Resumed() {
	if err := s.startup(s.Context); err != nil && s.Context.Err() == nil {
		slog.Warn("Read Dream accounts", "error", err)
		s.Schedule(0, time.Now().Add(time.Second))
	}
}

func (s *Service) startup(ctx context.Context) error {
	return s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT a.account_id FROM dream_accounts a WHERE a.paused=0 OR EXISTS
			(SELECT 1 FROM dream_cards c WHERE c.account_id=a.account_id AND c.status='generating')`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id int64
			if err := rows.Scan(&id); err != nil {
				return err
			}
			s.Signal(id)
		}
		return rows.Err()
	})
}

// limited holds Dream until a day's limit resets: its own allowance's at local midnight, or the
// cloud's.
func (s *Service) limited(ctx context.Context, id, version int64, resets time.Time, message string) error {
	s.Schedule(id, resets)
	return s.transition(ctx, id, version, core.QuotaReached, message, resets)
}

// cloudLimit is why Dream waits once the cloud provider's quota reaches Stops Cloud At, where it
// has only cloud models to use.
const cloudLimit = "Waiting for the Cloud Quota to Reset"

// tomorrow is when Dream's own allowance resets.
func tomorrow(now time.Time) time.Time {
	_, end := core.LocalDay(now)
	return end
}

// wait holds Dream until a known time, such as the end of an idle or model switch delay.
func (s *Service) wait(ctx context.Context, id, version int64, until time.Time, message string) error {
	s.Schedule(id, until)
	return s.transition(ctx, id, version, core.Waiting, message, until)
}

// poll looks again after a while, which says nothing of when Dream resumes.
func (s *Service) poll(ctx context.Context, id, version int64, after time.Duration, message string) error {
	s.Schedule(id, time.Now().Add(after))
	return s.transition(ctx, id, version, core.Waiting, message, time.Time{})
}

// transition records what Dream is doing, with why it waits and, where known, when it resumes.
func (s *Service) transition(ctx context.Context, id int64, version int64, status, message string, resumes time.Time) error {
	var changed bool
	var at int64
	if !resumes.IsZero() {
		at = resumes.UnixMilli()
	}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		result, err := tx.ExecContext(ctx, `UPDATE dream_accounts SET status=?,error=?,resumes_at=? WHERE account_id=? AND version=?
			AND (status IS NOT ? OR error IS NOT ? OR resumes_at IS NOT ?)`, status, message, at, id, version, status, message, at)
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		changed = n > 0
		return err
	})
	if changed {
		plugin.DreamStateChanged.Publish(s.Publish, id, plugin.DreamState{Status: status, Error: message, ResumesAt: at})
	}
	return err
}

// restAfter failures in a row within restFor set a model aside from Dream until the earliest of
// them is restFor old.
const (
	restAfter = 3
	restFor   = 6 * time.Hour
)
