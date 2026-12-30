package jobs

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"time"

	"github.com/maxexcloo/studio/internal/store/provenance"
)

// ClaimResubmit reports whether a job may be sent again after a restart, marking that it was:
// each job is sent again at most once.
func (s *Store) ClaimResubmit(ctx context.Context, id int64) (bool, error) {
	result, err := s.db.WriteDB.ExecContext(ctx, "UPDATE jobs SET resubmitted = 1 WHERE id = ? AND resubmitted = 0", id)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n == 1, err
}

// ordered is a job's resubmitted while its provider may hold an order that costs money, whether or not
// its ID was saved: such a job is never sent again by itself.
const ordered = "2"

// MarkOrdered records that a running job's order is about to leave, before it does. It fails for a
// job no longer running, whose order must not leave.
func (s *Store) MarkOrdered(ctx context.Context, id int64) error {
	result, err := s.db.WriteDB.ExecContext(ctx, "UPDATE jobs SET resubmitted = "+ordered+" WHERE id = ? AND status = 'running'", id)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n == 0 {
		return cmp.Or(err, sql.ErrNoRows)
	}
	return nil
}

// ClearOrdered records that a job's provider refused its order, so it may be sent again.
func (s *Store) ClearOrdered(ctx context.Context, id int64) error {
	_, err := s.db.WriteDB.ExecContext(ctx, "UPDATE jobs SET resubmitted = 0 WHERE id = ? AND resubmitted = "+ordered, id)
	return err
}

// Ordered reports whether a job's order may have reached its provider (MarkOrdered).
func (s *Store) Ordered(ctx context.Context, id int64) (bool, error) {
	var sent bool
	err := s.db.ReadDB.QueryRowContext(ctx, "SELECT resubmitted = "+ordered+" FROM jobs WHERE id = ?", id).Scan(&sent)
	return sent, err
}

// RequeueUnsent puts the running jobs their provider gave no ID back to wait, as Studio stops:
// nothing holds them, so the next start sends them again in their turn. One already ordered stays
// running, for the next start to stop. Those in inParts keep when they started, as ForgetStart says.
func (s *Store) RequeueUnsent(ctx context.Context, inParts []int64) error {
	kept, err := json.Marshal(append([]int64{}, inParts...))
	if err != nil {
		return err
	}
	_, err = s.db.WriteDB.ExecContext(ctx, `UPDATE jobs SET status = 'queued', progress = 0, waiting = '',
		started_at = CASE WHEN id IN (SELECT value FROM json_each(?)) THEN started_at END WHERE status = 'running' AND radiance_id = '' AND resubmitted <> `+ordered, string(kept))
	return err
}

// ForgetStart clears when a job going back to wait started, so its run time leaves out the wait. A
// long clip that has made parts keeps it, as the next run goes on from them.
func (s *Store) ForgetStart(ctx context.Context, id int64) error {
	_, err := s.db.WriteDB.ExecContext(ctx, "UPDATE jobs SET started_at = NULL WHERE id = ?", id)
	return err
}

// StartJob records when the provider took the job, the start of its run time.
func (s *Store) StartJob(ctx context.Context, id int64) error {
	_, err := s.db.WriteDB.ExecContext(ctx, "UPDATE jobs SET started_at = ? WHERE id = ? AND started_at IS NULL", time.Now().UnixMilli(), id)
	return err
}

// RetargetJob moves a running job to another provider, kind, model, request, enhancement and
// fallback, clearing its remote ID, its order and when it started.
func (s *Store) RetargetJob(ctx context.Context, j Job) (Job, error) {
	l := listedOf(j.Request)
	return scanJob(s.db.WriteDB.QueryRowContext(ctx, `
		UPDATE jobs SET kind = ?, provider = ?, model = ?, request = ?, enhance = ?, enhance_add_ons = ?, fallback = ?, prompt = ?, negative_prompt = ?, size = ?, aspect_ratio = ?,
			seconds = ?, seed = ?, steps = ?, count = ?, loras = ?, prompt_history = ?, radiance_id = '', started_at = NULL,
			resubmitted = iif(resubmitted = `+ordered+`, 0, resubmitted), updated_at = ?
		WHERE id = ? AND account_id = ? AND status = 'running' RETURNING `+jobColumns,
		j.Kind, cmp.Or(j.Provider, provenance.ProviderRadiance), j.Model, string(j.Request), j.Enhance, addOnsColumn(j.EnhanceAddOns), j.Fallback, l.prompt, l.negative, l.size, l.aspect, l.seconds, l.seed,
		l.steps, l.count, l.loras, j.History.Column(), time.Now().UnixMilli(), j.ID, j.AccountID))
}
