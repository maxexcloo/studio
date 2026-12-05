package queue

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/maxexcloo/studio/internal/store"
)

type AccountProvider interface {
	Authorize(context.Context, store.Account, string) error
	Admit(context.Context, *sql.Tx, store.Job) error
	// Credits is how many of the account's daily cloud generations the job uses.
	Credits(store.Job) int
}

var ErrInvalidJob = errors.New("invalid generation request")

var ErrDailyLimit = errors.New("your daily cloud generation limit has been reached")

// Prepare completes a job's request before admission: Library fills in the model's defaults
// beneath the supplied settings and expands @-mentioned people.
type Prepare func(ctx context.Context, a store.Account, job store.Job, params map[string]json.RawMessage) error

var ErrAdapterAccess = errors.New("your account does not have access to LoRAs")

func (q *Queue) SetPrepare(prepare Prepare) { q.prepareHook = prepare }

func (q *Queue) Admit(ctx context.Context, a store.Account, job store.Job) (store.Job, error) {
	job, err := q.prepare(ctx, a, job)
	if err != nil {
		return job, err
	}
	return q.Create(ctx, job)
}

// AdmitBatch commits a card's jobs and links before any provider can start.
func (q *Queue) AdmitBatch(ctx context.Context, a store.Account, jobs []store.Job, link func(context.Context, *sql.Tx, []store.Job) error) error {
	if err := q.ctx.Err(); err != nil {
		return err
	}
	for i, job := range jobs {
		if q.providers[job.Kind] == nil {
			return ErrUnknownKind
		}
		prepared, err := q.prepare(ctx, a, job)
		if err != nil {
			return err
		}
		jobs[i] = prepared
	}
	q.creating.Lock()
	defer q.creating.Unlock()
	saved, err := q.db.CreateJobBatch(ctx, jobs, link != nil, func(ctx context.Context, tx *sql.Tx, saved []store.Job) error {
		for _, job := range saved {
			if provider, ok := q.providers[job.Kind].(AccountProvider); ok {
				if err := provider.Admit(ctx, tx, job); err != nil {
					return err
				}
			}
		}
		if link == nil {
			return nil
		}
		return link(ctx, tx, saved)
	})
	if err != nil {
		return err
	}
	copy(jobs, saved)
	for _, job := range saved {
		q.dispatch(ctx, job)
	}
	return nil
}

// Prepare checks a job as Admit does and fills in the model's defaults without queueing it.
func (q *Queue) Prepare(ctx context.Context, a store.Account, job store.Job) (store.Job, error) {
	if q.providers[job.Kind] == nil {
		return job, ErrUnknownKind
	}
	return q.prepare(ctx, a, job)
}

func (q *Queue) Credits(job store.Job) int {
	if provider, ok := q.providers[job.Kind].(AccountProvider); ok {
		return provider.Credits(job)
	}
	return 0
}

func (q *Queue) prepare(ctx context.Context, a store.Account, job store.Job) (store.Job, error) {
	if provider, ok := q.providers[job.Kind].(AccountProvider); ok {
		if err := provider.Authorize(ctx, a, job.Model); err != nil {
			return job, FieldError{"model", err}
		}
	} else if err := q.db.CheckModel(ctx, a, job.Model); err != nil {
		return job, FieldError{"model", err}
	}
	params := map[string]json.RawMessage{}
	if err := json.Unmarshal(job.Request, &params); err != nil {
		return job, err
	}
	if params == nil {
		params = map[string]json.RawMessage{}
	}
	if q.prepareHook != nil {
		if err := q.prepareHook(ctx, a, job, params); err != nil {
			return job, err
		}
	}
	if err := q.validateReferences(ctx, a.ID, job.Kind, params); err != nil {
		return job, FieldError{"request.referenceIds", err}
	}
	if !a.Access.Features["loras"] {
		var prompt string
		_ = json.Unmarshal(params["prompt"], &prompt)
		if hasAdapter(params["lora"]) || hasAdapter(params["loras"]) || strings.Contains(strings.ToLower(prompt), "<lora:") {
			return job, FieldError{"request.loras", ErrAdapterAccess}
		}
	}
	body, err := json.Marshal(params)
	if err != nil {
		return job, err
	}
	job.AccountID, job.Request = a.ID, body
	return job, nil
}

func hasAdapter(raw json.RawMessage) bool {
	switch string(raw) {
	case "", "null", `""`, "[]", "{}":
		return false
	default:
		return true
	}
}

// FieldError names the request field a refused job got wrong, as a path such as
// "request.referenceIds", so the composer can show the blocker beside it.
type FieldError struct {
	Field string
	Err   error
}

func (e FieldError) Error() string { return e.Err.Error() }
func (e FieldError) Unwrap() error { return e.Err }
