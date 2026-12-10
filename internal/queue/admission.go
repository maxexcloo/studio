package queue

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

type AccountProvider interface {
	Authorize(context.Context, store.Account, string) error
	Admit(context.Context, *sql.Tx, store.Job) error
	// Credits is how many of the account's daily cloud generations the job uses.
	Credits(store.Job) int
}

var ErrInvalidJob = errors.New("Invalid generation request")

var ErrDailyLimit = errors.New("Your daily cloud generation limit has been reached")

// Prepare completes a job's request before admission: Library fills in the model's defaults
// beneath the supplied settings and expands @-mentioned people, who may add references.
type Prepare func(ctx context.Context, a store.Account, job *store.Job, params map[string]json.RawMessage) error

func (q *Queue) SetPrepare(hooks ...Prepare) { q.prepareHook = chain(hooks) }

// SetExpand sets the hooks that rewrite a job's request just before it runs, in order, such as
// Chat enhancing the prompt and Library turning @-mentions into words and references. The stored
// request keeps what the person typed.
func (q *Queue) SetExpand(hooks ...Prepare) { q.expandHook = chain(hooks) }

// chain runs the hooks that are set in order, stopping at the first error.
func chain(hooks []Prepare) Prepare {
	return func(ctx context.Context, a store.Account, job *store.Job, params map[string]json.RawMessage) error {
		for _, hook := range hooks {
			if hook != nil {
				if err := hook(ctx, a, job, params); err != nil {
					return err
				}
			}
		}
		return nil
	}
}

func (q *Queue) expanded(ctx context.Context, job store.Job) (store.Job, error) {
	if q.expandHook == nil {
		return job, nil
	}
	a, err := q.db.EnabledAccount(ctx, job.AccountID)
	if err != nil {
		return job, err
	}
	params := map[string]json.RawMessage{}
	if err := json.Unmarshal(job.Request, &params); err != nil {
		return job, err
	}
	if err := q.expandHook(ctx, a, &job, params); err != nil {
		return job, err
	}
	job.Request, err = json.Marshal(params)
	return job, err
}

func (q *Queue) Admit(ctx context.Context, a store.Account, job store.Job) (store.Job, error) {
	jobs := []store.Job{job}
	err := q.admit(ctx, a, jobs, nil)
	return jobs[0], err
}

// AdmitBatch commits a card's jobs and links before any provider can start.
func (q *Queue) AdmitBatch(ctx context.Context, a store.Account, jobs []store.Job, link func(context.Context, *sql.Tx, []store.Job) error) error {
	return q.admit(ctx, a, jobs, link)
}

// admit prepares the jobs, then charges and saves them in one transaction. A cloud job that the
// account's daily limit, counting the batch's earlier jobs, leaves no room for takes its prepared
// local fallback's place when its provider offers one.
func (q *Queue) admit(ctx context.Context, a store.Account, jobs []store.Job, link func(context.Context, *sql.Tx, []store.Job) error) error {
	if err := q.ctx.Err(); err != nil {
		return err
	}
	fallbacks := make([]*store.Job, len(jobs))
	for i, job := range jobs {
		prepared, local, err := q.prepareWithFallback(ctx, a, job)
		if err != nil {
			return err
		}
		jobs[i], fallbacks[i] = prepared, local
	}
	q.creating.Lock()
	defer q.creating.Unlock()
	saved, err := q.db.CreateJobBatch(ctx, jobs, q.charge(fallbacks), link)
	if err != nil {
		return err
	}
	copy(jobs, saved)
	for _, job := range saved {
		q.dispatch(ctx, job)
		if job.Fallback != "" {
			q.hub.Publish(job.AccountID, "job.fallback", job)
		}
		q.publishPrompt(ctx, job)
	}
	return nil
}

// publishPrompt tells the account's clients about the Recent prompt a job's insert recorded.
func (q *Queue) publishPrompt(ctx context.Context, job store.Job) {
	var request struct{ Prompt string }
	if job.StagedSet != "" || json.Unmarshal(job.Request, &request) != nil || request.Prompt == "" {
		return
	}
	if record, err := q.db.RecordedPrompt(ctx, job.AccountID, request.Prompt); err == nil {
		q.hub.Publish(job.AccountID, "prompt.changed", record)
	}
}

// prepareWithFallback prepares a job and, for a cloud job, the local job that takes its place
// past the account's daily limit.
func (q *Queue) prepareWithFallback(ctx context.Context, a store.Account, job store.Job) (store.Job, *store.Job, error) {
	prepared, err := q.prepare(ctx, a, job)
	if err != nil {
		return job, nil, err
	}
	if q.providers[job.Route()] == nil {
		return job, nil, ErrUnknownKind
	}
	if local, ok := q.fallback(ctx, a, prepared, FallbackLimit); ok {
		return prepared, &local, nil
	}
	return prepared, nil, nil
}

// charge admits each job inside the saving transaction, so later jobs count the credits earlier
// ones use; a cloud job past the limit takes its prepared fallback's place when it has one.
func (q *Queue) charge(fallbacks []*store.Job) func(context.Context, *sql.Tx, int, store.Job) (store.Job, error) {
	return func(ctx context.Context, tx *sql.Tx, i int, job store.Job) (store.Job, error) {
		provider, ok := q.providers[job.Route()].(AccountProvider)
		if !ok {
			return job, nil
		}
		err := provider.Admit(ctx, tx, job)
		if errors.Is(err, ErrDailyLimit) && fallbacks[i] != nil {
			return *fallbacks[i], nil
		}
		return job, err
	}
}

// Check runs every admission check Admit does, the cloud daily limit and its fallback included,
// without queueing: it charges the job in a transaction it then rolls back.
func (q *Queue) Check(ctx context.Context, a store.Account, job store.Job) error {
	prepared, local, err := q.prepareWithFallback(ctx, a, job)
	if err != nil {
		return err
	}
	prepared.CreatedAt = time.Now().UnixMilli()
	return q.db.DryRun(ctx, func(tx *sql.Tx) error {
		_, err := q.charge([]*store.Job{local})(ctx, tx, 0, prepared)
		return err
	})
}

// Prepare checks a job as Admit does and fills in the model's defaults without queueing it.
func (q *Queue) Prepare(ctx context.Context, a store.Account, job store.Job) (store.Job, error) {
	if q.providers[job.Route()] == nil {
		return job, ErrUnknownKind
	}
	return q.prepare(ctx, a, job)
}

func (q *Queue) Credits(job store.Job) int {
	if provider, ok := q.providers[job.Route()].(AccountProvider); ok {
		return provider.Credits(job)
	}
	return 0
}

func (q *Queue) prepare(ctx context.Context, a store.Account, job store.Job) (store.Job, error) {
	if provider, ok := q.providers[job.Route()].(AccountProvider); ok {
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
	if upscale, ok := q.providers[job.Route()].(*Upscale); ok {
		if err := upscale.check(ctx, a, job, params); err != nil {
			return job, err
		}
	}
	if err := takeReferences(&job, params); err != nil {
		return job, FieldError{"request.referenceIds", err}
	}
	if err := takeSettings(&job, params); err != nil {
		return job, err
	}
	q.frameVideo(ctx, a.ID, job, params)
	if q.prepareHook != nil {
		if err := q.prepareHook(ctx, a, &job, params); err != nil {
			return job, err
		}
	}
	if err := q.validateReferences(ctx, a.ID, job); err != nil {
		return job, FieldError{"request.referenceIds", err}
	}
	if err := q.validateMask(ctx, a.ID, job, params); err != nil {
		return job, FieldError{"request.mask", err}
	}
	if err := q.fitSize(ctx, job, params); err != nil {
		return job, FieldError{"request.size", err}
	}
	if err := q.fitBackground(ctx, job, params); err != nil {
		return job, err
	}
	if err := q.dropLoRAs(ctx, &job, params); err != nil {
		return job, err
	}
	if err := q.checkSeconds(ctx, job, params); err != nil {
		return job, FieldError{"request.seconds", err}
	}
	if !a.Access.Features["loras"] {
		var prompt string
		_ = json.Unmarshal(params["prompt"], &prompt)
		if hasAdapter(params["lora"]) || hasAdapter(params["loras"]) || strings.Contains(strings.ToLower(prompt), "<lora:") {
			return job, FieldError{"request.loras", store.FeatureError("loras")}
		}
	}
	if job.Kind != "upscale" {
		var prompt string
		if json.Unmarshal(params["prompt"], &prompt) != nil || strings.TrimSpace(prompt) == "" {
			return job, FieldError{"request.prompt", fmt.Errorf("%w: describe what you want to create", ErrInvalidJob)}
		}
	}
	body, err := json.Marshal(params)
	if err != nil {
		return job, err
	}
	job.AccountID, job.Request = a.ID, body
	if from, ok := ctx.Value(originKey{}).(jobOrigin); ok && job.Origin == "" {
		job.Origin, job.OriginRef, job.OriginDetail = from.Kind, from.Ref, from.Detail
		if job.ResultSet == "" && job.StagedSet == "" {
			job.ResultSet = from.run
		}
	}
	if job.Kind == "upscale" {
		job.Action = "upscale"
	}
	return job, nil
}

// takeSettings moves the request fields that are Studio's own onto the job: the trigger words
// chosen for its LoRAs and whether to upscale its results. A fallback is Studio's to record, never
// a request's.
func takeSettings(job *store.Job, params map[string]json.RawMessage) error {
	if raw, ok := params["loraTriggers"]; ok {
		if err := json.Unmarshal(raw, &job.LoRATriggers); err != nil {
			return FieldError{"request.loraTriggers", fmt.Errorf("%w: give the trigger words chosen for each LoRA", ErrInvalidJob)}
		}
	}
	if raw, ok := params["upscaleAfter"]; ok {
		if err := json.Unmarshal(raw, &job.UpscaleAfter); err != nil {
			return FieldError{"request.upscaleAfter", fmt.Errorf("%w: upscaleAfter is true or false", ErrInvalidJob)}
		}
	}
	for _, key := range []string{"fallbackFrom", "loraTriggers", "upscaleAfter"} {
		delete(params, key)
	}
	return nil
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

type originKey struct{}

type jobOrigin struct {
	store.Origin
	run string
}

// WithOrigin marks the jobs queued under ctx with who asked, such as a chat or an MCP client, and
// gathers their results into run, such as a chat turn, when it is set.
func WithOrigin(ctx context.Context, from store.Origin, run string) context.Context {
	return context.WithValue(ctx, originKey{}, jobOrigin{from, run})
}
