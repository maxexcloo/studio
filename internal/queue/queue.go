package queue

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/store"
)

type Provider interface {
	Run(context.Context, store.Job, *Reporter) error
	Cancel(context.Context, store.Job) error
}

var ErrUnknownKind = errors.New("unknown job kind")

type Queue struct {
	ctx       context.Context
	db        *store.Store
	files     *media.Files
	hub       *events.Hub
	providers map[string]Provider

	mu     sync.Mutex
	active map[int64]*run
	wg     sync.WaitGroup
}

type run struct {
	job    store.Job
	cancel context.CancelFunc
	done   chan struct{}
}

func New(ctx context.Context, db *store.Store, files *media.Files, hub *events.Hub, providers map[string]Provider) *Queue {
	return &Queue{ctx: ctx, db: db, files: files, hub: hub, providers: providers, active: make(map[int64]*run)}
}

func (q *Queue) Resume() error {
	jobs, err := q.db.Unfinished(q.ctx)
	if err != nil {
		return err
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	for _, job := range jobs {
		switch {
		case job.Status == "cancelling" && job.RadianceID == "":
			job.Status = "cancelled"
			err = q.update(&run{job: job}, job, "job.cancelled")
		case q.providers[job.Kind] == nil || (job.Status == "running" && job.RadianceID == ""):
			job.Status = "failed"
			job.Error = fmt.Sprintf("%s generation was interrupted by a Studio restart before a resumable job ID was available", job.Kind)
			err = q.update(&run{job: job}, job, "job.failed")
		default:
			q.launch(job)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func (q *Queue) Create(ctx context.Context, job store.Job) (store.Job, error) {
	if q.providers[job.Kind] == nil {
		return job, ErrUnknownKind
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	if err := q.ctx.Err(); err != nil {
		return job, err
	}
	job, err := q.db.CreateJob(ctx, job)
	if err != nil {
		return job, err
	}
	q.hub.Publish(job.AccountID, "job.queued", job)
	q.launch(job)
	return job, nil
}

func (q *Queue) Cancel(ctx context.Context, account, id int64) (store.Job, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	active := q.active[id]
	if active == nil || active.job.AccountID != account {
		return q.db.Job(ctx, account, id)
	}
	job := active.job
	switch job.Status {
	case "queued", "running":
		job.Status = "cancelling"
		if err := q.update(active, job, "job.cancelling"); err != nil {
			return job, err
		}
		active.cancel()
	}
	return active.job, nil
}

func (q *Queue) Wait() { q.wg.Wait() }

// Drain gives work without a remote ID time to finish before the host interrupts it.
func (q *Queue) Drain(ctx context.Context) {
	q.mu.Lock()
	pending := make([]<-chan struct{}, 0, len(q.active))
	for _, run := range q.active {
		if run.job.RadianceID == "" {
			pending = append(pending, run.done)
		}
	}
	q.mu.Unlock()
	for _, done := range pending {
		select {
		case <-done:
		case <-ctx.Done():
			return
		}
	}
}

func (q *Queue) launch(job store.Job) {
	ctx, cancel := context.WithCancel(q.ctx)
	active := &run{job: job, cancel: cancel, done: make(chan struct{})}
	q.active[job.ID] = active
	q.wg.Go(func() {
		defer cancel()
		if err := q.process(ctx, active); err != nil && q.ctx.Err() == nil {
			slog.Error("update generation job", "id", job.ID, "error", err)
		}
		q.mu.Lock()
		delete(q.active, job.ID)
		close(active.done)
		q.mu.Unlock()
	})
}

func (q *Queue) start(active *run) (store.Job, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	job := active.job
	if job.Status == "queued" {
		job.Status = "running"
		if err := q.update(active, job, "job.progress"); err != nil {
			return job, err
		}
	}
	return active.job, nil
}

func (q *Queue) process(ctx context.Context, active *run) error {
	if err := q.ctx.Err(); err != nil {
		return err
	}
	job, err := q.start(active)
	if err != nil {
		return err
	}
	provider := q.providers[job.Kind]
	var batch *media.Batch
	if job.Status == "running" {
		batch, err = q.files.NewBatch()
		if err == nil {
			defer batch.Close()
			err = provider.Run(ctx, job, &Reporter{q, active, batch})
		}
	}
	q.mu.Lock()
	job = active.job
	if job.Status == "cancelling" {
		q.mu.Unlock()
		if err := q.cancelRemote(provider, job); err != nil {
			return err
		}
		q.mu.Lock()
		defer q.mu.Unlock()
		job.Status = "cancelled"
		return q.update(active, job, "job.cancelled")
	}
	defer q.mu.Unlock()
	if q.ctx.Err() != nil {
		return q.ctx.Err()
	}
	if err == nil {
		job, err = q.files.Commit(ctx, job, batch)
		if err == nil {
			active.job = job
			q.hub.Publish(job.AccountID, "job.done", job)
			return nil
		}
	}
	job.Status, job.Error = "failed", err.Error()
	return q.update(active, job, "job.failed")
}

func (q *Queue) cancelRemote(provider Provider, job store.Job) error {
	if job.RadianceID == "" {
		return nil
	}
	for {
		if err := provider.Cancel(q.ctx, job); err == nil {
			return nil
		}
		if err := wait(q.ctx, 5*time.Second); err != nil {
			return err
		}
	}
}

func (q *Queue) update(active *run, job store.Job, event string) error {
	updated, err := q.db.UpdateJob(context.WithoutCancel(q.ctx), job)
	if err != nil {
		return err
	}
	active.job = updated
	if event != "" {
		q.hub.Publish(job.AccountID, event, updated)
	}
	return nil
}

func wait(ctx context.Context, delay time.Duration) error {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}
