package queue

import (
	"context"
	"errors"

	"github.com/maxexcloo/studio/internal/store"
)

var ErrJobState = errors.New("the job cannot be changed in its current state")

var ErrLinkedJob = errors.New("this job belongs to a Dream card or comparison; run it again there")

func (q *Queue) dispatch(job store.Job, held bool) {
	if held {
		q.hub.Publish(job.AccountID, "job.queued", job)
	} else {
		q.launch(job, true)
	}
}

func (q *Queue) Pause(ctx context.Context, account int64, paused bool) (store.QueueState, error) {
	q.creating.Lock()
	defer q.creating.Unlock()
	if err := q.db.SetQueuePaused(ctx, account, paused); err != nil {
		return store.QueueState{}, err
	}
	if !paused {
		waiting, err := q.db.Waiting(ctx, account)
		if err != nil {
			return store.QueueState{}, err
		}
		// Each job reaches its provider before the next starts, so providers receive queue order.
		for _, job := range waiting {
			if q.activeRun(job.ID) == nil && q.providers[job.Kind] != nil {
				active := q.launch(job, false)
				select {
				case <-active.submitted:
				case <-active.done:
				}
			}
		}
	}
	state, err := q.db.QueueState(ctx, account)
	if err == nil {
		q.hub.Publish(account, "queue.state", state)
	}
	return state, err
}

func (q *Queue) Retry(ctx context.Context, a store.Account, id int64) (store.Job, error) {
	old, err := q.db.JobRequest(ctx, a.ID, id)
	if err != nil {
		return old, err
	}
	if old.Status != "failed" && old.Status != "cancelled" {
		return old, ErrJobState
	}
	if !old.Retryable {
		return old, ErrLinkedJob
	}
	return q.Admit(ctx, a, store.Job{Kind: old.Kind, Model: old.Model, Request: old.Request, ParentID: old.ParentID, ResultSet: old.ResultSet})
}

func (q *Queue) Move(ctx context.Context, account, id int64, position int) (store.Job, error) {
	q.creating.Lock()
	defer q.creating.Unlock()
	if q.activeRun(id) != nil {
		return store.Job{}, ErrJobState
	}
	job, err := q.db.MoveWaiting(ctx, account, id, position)
	if err == nil {
		q.hub.Publish(account, "job.moved", job)
	}
	return job, err
}

func (q *Queue) CancelWaiting(ctx context.Context, account int64) ([]store.Job, error) {
	list, err := q.db.Waiting(ctx, account)
	if err != nil {
		return nil, err
	}
	cancelled := []store.Job{}
	for _, job := range list {
		job, err = q.cancel(ctx, account, job.ID, true)
		if err != nil {
			return cancelled, err
		}
		if job.Status == "cancelled" || job.Status == "cancelling" {
			cancelled = append(cancelled, job)
		}
	}
	return cancelled, nil
}
