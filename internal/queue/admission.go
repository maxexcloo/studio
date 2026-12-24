package queue

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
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

// Refunder gives back what Admit charged for a job.
type Refunder interface {
	Refund(context.Context, store.Job) error
}

// refund gives back what a job was charged when it ends without a result or leaves its provider,
// so a retry, which is charged again, isn't charged twice.
func (q *Queue) refund(job store.Job) {
	if provider, ok := q.providers[job.Route()].(Refunder); ok {
		if err := provider.Refund(context.WithoutCancel(q.ctx), job); err != nil {
			slog.Warn("Refund a job that never ran", "job", job.ID, "error", err)
		}
	}
}

var ErrInvalidJob = errors.New("Invalid generation request")

var ErrDailyLimit = errors.New("Your daily cloud generation limit has been reached")

// CloudResetsAt is when the daily cloud limit next resets; its days run in UTC.
func CloudResetsAt(now time.Time) time.Time {
	return now.UTC().Truncate(24 * time.Hour).Add(24 * time.Hour)
}

var ErrUnknownModel = errors.New("There is no such model")

// Prepare completes a job's request before admission, as Library fills in the model's defaults
// beneath the supplied settings.
type Prepare func(ctx context.Context, a store.Account, job *store.Job, params map[string]json.RawMessage) error

func (q *Queue) SetPrepare(hooks ...Prepare) { q.prepareHook = chain(hooks) }

// SetExpand sets the hooks that rewrite a job's request just before it runs, in order, such as
// Chat enhancing the prompt and Library adding LoRA triggers and negatives. The stored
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
	if err := q.expandHook(forWork(ctx), a, &job, params); err != nil {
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
	if slices.ContainsFunc(jobs, paced) {
		q.ensureFleet(ctx)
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
	refs := make([][]store.Reference, len(jobs))
	for i, job := range jobs {
		refs[i] = job.References
	}
	copy(jobs, saved)
	if slices.ContainsFunc(saved, paced) {
		q.ensureFleet(ctx)
	}
	if slices.ContainsFunc(saved, ownWork) {
		q.yieldDream()
	}
	for _, job := range q.byAffinity(saved) {
		q.dispatch(ctx, job)
	}
	for _, job := range saved {
		if job.Fallback != "" {
			q.hub.Publish(job.AccountID, "job.fallback", job)
		}
		q.publishPrompt(ctx, job)
	}
	q.likeAnimated(ctx, saved, refs)
	return nil
}

// likeAnimated stars the source image when a user animates it, unless it is already liked.
// Dream's own background video jobs are excluded so Dream never manufactures user verdicts.
func (q *Queue) likeAnimated(ctx context.Context, jobs []store.Job, refs [][]store.Reference) {
	type key struct{ account, media int64 }
	seen := map[key]bool{}
	star := "star"
	for i, job := range jobs {
		if job.Kind != "video" || job.Origin == "dream" {
			continue
		}
		var ids []int64
		if job.Action == "animate" && job.ParentID != nil && *job.ParentID > 0 {
			ids = append(ids, *job.ParentID)
		}
		for _, ref := range refs[i] {
			if ref.ID > 0 && (ref.Role == "" || ref.Role == "start" || ref.Role == "reference") {
				ids = append(ids, ref.ID)
			}
		}
		for _, id := range ids {
			k := key{job.AccountID, id}
			if seen[k] {
				continue
			}
			seen[k] = true
			item, err := q.db.Media(ctx, job.AccountID, id)
			if err != nil || item.Kind != "image" || item.Verdict == "star" {
				continue
			}
			if updated, err := q.db.Verdict(ctx, job.AccountID, id, &star); err == nil {
				q.hub.Publish(job.AccountID, "media.verdict", updated)
			}
		}
	}
}

// publishPrompt tells the account's clients about the Recent prompt a job's insert recorded.
func (q *Queue) publishPrompt(ctx context.Context, job store.Job) {
	var request struct{ Prompt string }
	if job.Staged || json.Unmarshal(job.Request, &request) != nil || request.Prompt == "" {
		return
	}
	if record, err := q.db.RecordedPrompt(ctx, job.AccountID, job.Kind, request.Prompt); err == nil {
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
	if paced(job) && !q.knownModel(ctx, job.Model) {
		return job, FieldError{"model", fmt.Errorf("%w: %s", ErrUnknownModel, job.Model)}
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
	if audio, ok := q.providers[job.Route()].(*Audio); ok {
		if err := audio.check(ctx, q.db, a, job, params); err != nil {
			return job, err
		}
	}
	if err := roleReferences(&job); err != nil {
		return job, FieldError{"request.references", err}
	}
	q.frameVideo(ctx, a.ID, job, params)
	// Radiance makes its own default count unless told.
	if _, set := params["n"]; !set && job.Route() == "image" {
		count, err := q.db.ImageCount(ctx, a.ID)
		if err != nil {
			return job, err
		}
		params["n"], _ = json.Marshal(count)
	}
	if job.Route() == "image" {
		var count int
		if json.Unmarshal(params["n"], &count) != nil || count < 1 || count > store.MaxImageCount {
			return job, FieldError{"request.n", fmt.Errorf("%w: choose 1 to %d images", ErrInvalidJob, store.MaxImageCount)}
		}
	}
	if job.UpscaleAfter != nil {
		if _, err := afterSize(job.UpscaleAfter.Size); err != nil {
			return job, err
		}
	}
	// Hooks read who asked, such as Chat leaving a prompt Chat wrote unenhanced.
	if from, ok := ctx.Value(originKey{}).(jobOrigin); ok && job.Origin == "" {
		job.Origin, job.OriginRef, job.OriginDetail = from.Kind, from.Ref, from.Detail
		if job.SetID == nil {
			job.Run = from.run
		}
	}
	if q.prepareHook != nil {
		_, sized := params["size"]
		if err := q.prepareHook(forWork(ctx), a, &job, params); err != nil {
			return job, err
		}
		if !sized {
			q.frameEdit(ctx, a.ID, job, params)
		}
	}
	if err := q.validateReferences(ctx, a.ID, job); err != nil {
		return job, FieldError{"request.references", err}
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
	if job.Kind == "upscale" {
		job.Action = "upscale"
	}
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
// "request.references", so the composer can show the blocker beside it.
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

// From is who WithOrigin said asked under ctx, its Kind empty for Studio's own screens.
func From(ctx context.Context) store.Origin {
	from, _ := ctx.Value(originKey{}).(jobOrigin)
	return from.Origin
}

// Run is the run WithOrigin gave ctx, such as a conversation's turn, or "".
func Run(ctx context.Context) string {
	from, _ := ctx.Value(originKey{}).(jobOrigin)
	return from.run
}
