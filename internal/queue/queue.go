package queue

import (
	"context"
	"database/sql"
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
var ErrFinishing = errors.New("job results are being saved")

type Preview struct {
	MIME string
	Data []byte
}

type Queue struct {
	ctx         context.Context
	db          *store.Store
	files       *media.Files
	hub         *events.Hub
	prepareHook Prepare
	expandHook  Prepare
	providers   map[string]Provider

	creating sync.Mutex
	mu       sync.Mutex
	active   map[int64]*run
	wg       sync.WaitGroup
}

type run struct {
	cancel     context.CancelFunc
	done       chan struct{}
	submitOnce sync.Once
	submitted  chan struct{}

	mu        sync.Mutex
	job       store.Job
	finishing bool
	previews  map[int]Preview
	// progressAt is when the provider last showed the run advancing; zero while it waits upstream.
	progressAt time.Time
	// stalled is the stall limit the run was stopped for.
	stalled time.Duration
}

func New(ctx context.Context, db *store.Store, files *media.Files, hub *events.Hub, providers map[string]Provider) *Queue {
	return &Queue{ctx: ctx, db: db, files: files, hub: hub, providers: providers, active: make(map[int64]*run)}
}

func (q *Queue) Resume() error {
	jobs, err := q.db.Unfinished(q.ctx)
	if err != nil {
		return err
	}
	for _, job := range jobs {
		if job.Status == "queued" && q.providers[job.Kind] != nil {
			held, err := q.db.JobHeld(q.ctx, job.AccountID, job.GroupID)
			if err != nil {
				slog.Error("read queue hold; the job stays queued", "job", job.ID, "error", err)
			}
			if held || err != nil {
				continue
			}
		}
		switch {
		case job.Status == "cancelling" && job.RadianceID == "":
			job.Status = "cancelled"
			err = q.update(&run{job: job}, job, "job.cancelled")
		case q.providers[job.Kind] == nil:
			job.Status = "failed"
			job.Error = fmt.Sprintf("Studio no longer runs %s work: the plugin that ran it isn't enabled", job.Kind)
			err = q.update(&run{job: job}, job, "job.failed")
		case job.Status == "running" && job.RadianceID == "":
			job.Status = "failed"
			job.Error = fmt.Sprintf("%s generation was interrupted by a Studio restart before a resumable job ID was available", job.Kind)
			interrupted := &run{job: job}
			if err = q.update(interrupted, job, "job.failed"); err == nil && interrupted.job.Retryable && !job.Retried {
				q.retryStalled(interrupted.job)
			}
		default:
			q.launch(job, false)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func (q *Queue) activeRun(id int64) *run {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.active[id]
}

func (q *Queue) Preview(account, id int64, index int) (Preview, bool) {
	active := q.activeRun(id)
	if active == nil {
		return Preview{}, false
	}
	active.mu.Lock()
	defer active.mu.Unlock()
	if active.job.AccountID != account {
		return Preview{}, false
	}
	preview, ok := active.previews[index]
	return preview, ok
}

func (q *Queue) Cancel(ctx context.Context, account, id int64) (store.Job, error) {
	return q.cancel(ctx, account, id, false)
}

func (q *Queue) cancel(ctx context.Context, account, id int64, waitingOnly bool) (store.Job, error) {
	active := q.activeRun(id)
	if active == nil {
		// A list request can see the queued row while Create is still registering it.
		q.creating.Lock()
		active = q.activeRun(id)
		if active == nil {
			job, err := q.db.Job(ctx, account, id)
			if err == nil && job.Status == "queued" {
				job.Status = "cancelled"
				held := &run{job: job}
				err = q.update(held, job, "job.cancelled")
				job = held.job
			}
			q.creating.Unlock()
			return job, err
		}
		q.creating.Unlock()
	}

	active.mu.Lock()
	defer active.mu.Unlock()
	job := active.job
	if job.AccountID != account {
		return store.Job{}, sql.ErrNoRows
	}
	if waitingOnly && job.Status != "queued" {
		return job, nil
	}
	if active.finishing {
		return job, ErrFinishing
	}
	switch job.Status {
	case "queued", "running":
		job.Status = "cancelling"
		if err := q.update(active, job, "job.cancelling"); err != nil {
			return job, err
		}
		active.previews = nil
		active.cancel()
	}
	return active.job, nil
}

func (q *Queue) Wait() { q.wg.Wait() }

// Drain gives work without a remote ID time to finish before the host interrupts it.
func (q *Queue) Drain(ctx context.Context) {
	q.mu.Lock()
	active := make([]*run, 0, len(q.active))
	for _, run := range q.active {
		active = append(active, run)
	}
	q.mu.Unlock()
	for _, run := range active {
		run.mu.Lock()
		wait := run.job.RadianceID == ""
		run.mu.Unlock()
		if wait {
			select {
			case <-run.done:
			case <-ctx.Done():
				return
			}
		}
	}
}

func (q *Queue) launch(job store.Job, announce bool) *run {
	q.mu.Lock()
	defer q.mu.Unlock()
	ctx, cancel := context.WithCancel(q.ctx)
	active := &run{job: job, cancel: cancel, done: make(chan struct{}), submitted: make(chan struct{})}
	q.active[job.ID] = active
	if announce {
		q.hub.Publish(job.AccountID, "job.queued", job)
	}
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
	return active
}

func (q *Queue) start(active *run) (store.Job, error) {
	active.mu.Lock()
	defer active.mu.Unlock()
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
	var reporter *Reporter
	if job.Status == "running" {
		batch, err = q.files.NewBatch()
		if err == nil {
			defer batch.Close()
			job, err = q.expanded(ctx, job)
			if err == nil {
				job, err = q.withReferences(ctx, job)
			}
			if err == nil {
				reporter = &Reporter{queue: q, run: active, batch: batch}
				err = q.watched(ctx, active, func() error { return provider.Run(ctx, job, reporter) })
			}
		}
	}
	active.mu.Lock()
	job = active.job
	stalled := err != nil && active.stalled > 0 && job.Status == "running"
	active.previews = nil
	// A stalled run stays cancellable while its stop is confirmed.
	active.finishing = job.Status != "cancelling" && !stalled
	active.mu.Unlock()

	if job.Status == "cancelling" || stalled {
		// A cloud job that fell back runs, and cancels, on its new provider.
		err = q.cancelRemote(q.providers[job.Kind], job)
		if q.ctx.Err() != nil {
			return q.ctx.Err()
		}
		active.mu.Lock()
		job = active.job
		if job.Status == "running" {
			stop := err
			err = q.stopStalled(active, stop)
			failed := active.job
			active.mu.Unlock()
			if err == nil && stop == nil && failed.Retryable && !failed.Retried {
				q.retryStalled(failed)
			}
			return err
		}
		defer active.mu.Unlock()
		if err != nil {
			job.Status, job.Error = "failed", err.Error()
			return q.update(active, job, "job.failed")
		}
		job.Status = "cancelled"
		return q.update(active, job, "job.cancelled")
	}

	if q.ctx.Err() != nil {
		return q.ctx.Err()
	}
	if err == nil {
		job, err = q.files.Commit(ctx, job, batch)
	}
	if err == nil {
		for _, done := range reporter.committed {
			done()
		}
	}
	active.mu.Lock()
	defer active.mu.Unlock()
	defer func() { active.finishing = false }()
	if err == nil {
		active.job = job
		q.hub.Publish(job.AccountID, "job.done", job)
		q.settled(job)
		return nil
	}
	if q.ctx.Err() != nil {
		return q.ctx.Err()
	}
	job.Status, job.Error = "failed", err.Error()
	return q.update(active, job, "job.failed")
}

func (q *Queue) cancelRemote(provider Provider, job store.Job) error {
	if job.RadianceID == "" {
		return nil
	}
	const attempts = 3
	var err error
	for i := range attempts {
		if i > 0 {
			if err := wait(q.ctx, time.Duration(i)*500*time.Millisecond); err != nil {
				return err
			}
		}
		ctx, cancel := context.WithTimeout(q.ctx, 5*time.Second)
		err = provider.Cancel(ctx, job)
		cancel()
		if err == nil {
			return nil
		}
	}
	return fmt.Errorf("could not cancel upstream job after %d attempts: %w", attempts, err)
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
	if updated.Status == "failed" || updated.Status == "cancelled" {
		q.settled(updated)
	}
	return nil
}

// settled drops the job's group pause once the whole group has finished.
func (q *Queue) settled(job store.Job) {
	if err := q.db.ClearGroupHold(context.WithoutCancel(q.ctx), job.AccountID, job.GroupID); err != nil {
		slog.Error("clear a finished group's pause", "group", job.GroupID, "error", err)
	}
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
