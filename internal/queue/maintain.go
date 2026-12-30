package queue

import (
	"context"
	"database/sql"
	"errors"
	"slices"

	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// ErrMaintainAction explains what Maintain does.
var ErrMaintainAction = errors.New("Choose stop, retry or clear")

// Maintain acts on an administrator's chosen jobs of any account: stop ends unfinished work, retry
// runs failed and cancelled work again and clear takes it out of the queue. It returns what is
// still open.
func (q *Queue) Maintain(ctx context.Context, actor int64, action string, ids []int64) ([]jobs.AccountJob, error) {
	if !slices.Contains([]string{"stop", "retry", "clear"}, action) {
		return nil, ErrMaintainAction
	}
	open, err := q.db.Jobs.OpenJobs(ctx, actor)
	if err != nil {
		return nil, err
	}
	chosen := map[int64][]int64{}
	for _, job := range open {
		if slices.Contains(ids, job.ID) {
			chosen[job.AccountID] = append(chosen[job.AccountID], job.ID)
		}
	}
	for account, ids := range chosen {
		switch action {
		case "stop":
			_, err = q.CancelEach(ctx, account, ids)
		case "retry":
			var a accounts.Account
			if a, err = q.db.Accounts.EnabledAccount(ctx, account); errors.Is(err, sql.ErrNoRows) {
				continue
			} else if err == nil {
				q.RetryEach(ctx, a, ids)
			}
		case "clear":
			var n int64
			if n, err = q.db.Jobs.ArchiveJobs(ctx, account, ids); err == nil && n > 0 {
				jobs.QueueCleared.Publish(q.hub.Publish, account, jobs.Cleared{Cleared: n})
			}
		}
		if err != nil {
			return nil, err
		}
	}
	return q.db.Jobs.OpenJobs(ctx, actor)
}
