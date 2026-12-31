package queue

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/queue/prompthistory"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/recentprompts"
	"github.com/maxexcloo/studio/internal/store/settings"
)

type AccountProvider interface {
	Authorize(context.Context, accounts.Account, string) error
	Admit(context.Context, *sql.Tx, jobs.Job) error
}

// CheckProvider is a provider that reads a request against its model before the job is admitted.
type CheckProvider interface {
	Check(ctx context.Context, a accounts.Account, job jobs.Job, params map[string]json.RawMessage) error
}

// Prepare completes a job's request before admission, as Library fills in the model's defaults
// beneath the supplied settings.
type Prepare func(ctx context.Context, a accounts.Account, job *jobs.Job, params map[string]json.RawMessage) error

func (q *Queue) SetPrepare(hooks ...Prepare) { q.prepareHook = chain(hooks) }

// SetExpand sets the hooks that rewrite a job's request just before it runs, in order, such as
// Chat enhancing the prompt and Library adding LoRA triggers and negatives. The stored
// request keeps what the person typed.
func (q *Queue) SetExpand(hooks ...Prepare) { q.rewriter.Rewrite = chain(hooks) }

// SetRewriters sets what says how many of an account's prompts its text model may rewrite at once
// for one run.
func (q *Queue) SetRewriters(limit func(context.Context, accounts.Account) int) {
	q.rewriter.Limit = limit
}

// chain runs the hooks that are set in order, stopping at the first error.
func chain(hooks []Prepare) Prepare {
	return func(ctx context.Context, a accounts.Account, job *jobs.Job, params map[string]json.RawMessage) error {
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

func (q *Queue) Admit(ctx context.Context, a accounts.Account, job jobs.Job) (jobs.Job, error) {
	batch := []jobs.Job{job}
	err := q.admit(ctx, a, batch, func(jobs []jobs.Job) ([]jobs.Job, error) {
		return q.db.Jobs.CreateJobBatch(ctx, jobs, q.admitJob, nil)
	})
	return batch[0], err
}

// AdmitBatch commits a card's jobs and links before any provider can start.
func (q *Queue) AdmitBatch(ctx context.Context, a accounts.Account, batch []jobs.Job, link func(context.Context, *sql.Tx, []jobs.Job) error) error {
	return q.admit(ctx, a, batch, func(jobs []jobs.Job) ([]jobs.Job, error) {
		return q.db.Jobs.CreateJobBatch(ctx, jobs, q.admitJob, link)
	})
}

// Recreate queues reuse runs of the account's items in one batch (jobrequest.Reuser.Jobs), answering
// them and the items it skipped.
func (q *Queue) Recreate(ctx context.Context, a accounts.Account, ids []int64, r jobrequest.Reuse) ([]jobs.Job, []int64, error) {
	jobs, skipped, err := q.reuser.Jobs(ctx, a, ids, r)
	if err != nil {
		return nil, nil, err
	}
	return jobs, skipped, q.AdmitBatch(ctx, a, jobs, nil)
}

// AdmitRecorded admits jobs as AdmitBatch does, with record noting them in the transaction that
// saves them. It returns an error only when none was saved.
func (q *Queue) AdmitRecorded(ctx context.Context, a accounts.Account, batch []jobs.Job, record func(context.Context, *sql.Tx, []jobs.Job) error) error {
	return q.admit(ctx, a, batch, func(jobs []jobs.Job) ([]jobs.Job, error) {
		return q.db.Jobs.CreateRecordedJobs(ctx, jobs, q.admitJob, record)
	})
}

// admit prepares the jobs, then checks and saves them in create's one transaction.
func (q *Queue) admit(ctx context.Context, a accounts.Account, jobs []jobs.Job, create func([]jobs.Job) ([]jobs.Job, error)) error {
	refs, err := q.save(ctx, a, jobs, create)
	if err != nil {
		return err
	}
	q.likeAnimated(ctx, a, jobs, refs)
	return nil
}

// save admits the jobs and starts them, returning the references each was asked with.
func (q *Queue) save(ctx context.Context, a accounts.Account, batch []jobs.Job, create func([]jobs.Job) ([]jobs.Job, error)) (refs [][]provenance.Reference, err error) {
	if err := q.ctx.Err(); err != nil {
		return nil, err
	}
	batchImages, refused := jobrequest.CountImages(ctx, batch)
	defer func() {
		if err != nil {
			refused()
		}
	}()
	for i, job := range batch {
		prepared, err := q.checked(ctx, a, job, batchImages)
		if err != nil {
			return nil, err
		}
		batch[i] = prepared
	}
	// Read before the lock, which every admission, cancel, move and pause takes.
	if slices.ContainsFunc(batch, paced) {
		q.ensureFleet(ctx)
	}
	q.creating.Lock()
	defer q.creating.Unlock()
	saved, err := create(batch)
	if err != nil {
		return nil, err
	}
	refs = make([][]provenance.Reference, len(batch))
	for i, job := range batch {
		refs[i] = job.References
	}
	copy(batch, saved)
	if slices.ContainsFunc(saved, ownWork) {
		q.yieldDream()
	}
	for _, job := range q.byAffinity(saved) {
		q.dispatch(ctx, job)
	}
	for _, job := range saved {
		if job.Fallback != "" {
			jobs.JobFallback.Publish(q.hub.Publish, job.AccountID, job)
		}
		q.publishPrompt(ctx, job)
	}
	return refs, nil
}

// likeAnimated stars the source image when a user animates it, unless it is already liked. Running a
// job again likes nothing, as the picture may have been disliked since.
// Dream's own background video jobs are excluded so Dream never manufactures user verdicts, and so is
// the hidden last frame an extended clip continues from, which nobody sees or chose.
func (q *Queue) likeAnimated(ctx context.Context, a accounts.Account, jobs []jobs.Job, refs [][]provenance.Reference) {
	seen := map[int64]bool{}
	star := "star"
	for i, job := range jobs {
		if job.Kind != "video" || job.Origin == "dream" || job.RetryOf != 0 {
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
			if seen[id] {
				continue
			}
			seen[id] = true
			item, err := q.db.Items.Media(ctx, a.ID, id)
			if err != nil || item.Kind != "image" || item.Verdict == "star" || item.Hidden && item.Action == "frame" {
				continue
			}
			if item, _, err := q.db.Items.Rate(ctx, a.ID, id, &star); err == nil {
				items.MediaVerdict.Publish(q.hub.Publish, a.ID, item)
			}
		}
	}
}

// publishPrompt tells the account's clients about the Recent prompt a job's insert recorded.
func (q *Queue) publishPrompt(ctx context.Context, job jobs.Job) {
	var request struct{ Prompt string }
	if job.Staged || json.Unmarshal(job.Request, &request) != nil || request.Prompt == "" {
		return
	}
	if record, err := q.db.Prompts.RecordedPrompt(ctx, job.AccountID, job.Kind, request.Prompt); err == nil {
		recentprompts.PromptChanged.Publish(q.hub.Publish, job.AccountID, record)
	}
}

// checked prepares a job for a provider Studio has.
func (q *Queue) checked(ctx context.Context, a accounts.Account, job jobs.Job, batchImages int) (jobs.Job, error) {
	prepared, err := q.prepare(ctx, a, job, batchImages)
	if err != nil {
		return job, err
	}
	if q.providers[job.Route()] == nil {
		return job, failures.ErrUnknownKind
	}
	return prepared, nil
}

// admitJob runs a job's provider's own checks inside the saving transaction.
func (q *Queue) admitJob(ctx context.Context, tx *sql.Tx, _ int, job jobs.Job) (jobs.Job, error) {
	if provider, ok := q.providers[job.Route()].(AccountProvider); ok {
		return job, provider.Admit(ctx, tx, job)
	}
	return job, nil
}

// Check runs every admission check Admit does without queueing, in a transaction it then rolls back.
func (q *Queue) Check(ctx context.Context, a accounts.Account, job jobs.Job) error {
	return q.CheckBatch(ctx, a, job, 0)
}

// CheckBatch runs Check on one job of a request making a number of images, which may draft it.
func (q *Queue) CheckBatch(ctx context.Context, a accounts.Account, job jobs.Job, images int) error {
	prepared, err := q.checked(ctx, a, job, images)
	if err != nil {
		return err
	}
	prepared.CreatedAt = time.Now().UnixMilli()
	return q.db.DryRun(ctx, func(tx *sql.Tx) error {
		_, err := q.admitJob(ctx, tx, 0, prepared)
		return err
	})
}

// Prepare checks a job as Admit does and fills in the model's defaults without queueing it.
func (q *Queue) Prepare(ctx context.Context, a accounts.Account, job jobs.Job) (jobs.Job, error) {
	if q.providers[job.Route()] == nil {
		return job, failures.ErrUnknownKind
	}
	return q.prepare(ctx, a, job, 0)
}

func (q *Queue) prepare(ctx context.Context, a accounts.Account, job jobs.Job, batchImages int) (jobs.Job, error) {
	if provider, ok := q.providers[job.Route()].(AccountProvider); ok {
		if err := provider.Authorize(ctx, a, job.Model); err != nil {
			return job, failures.FieldError{Field: "model", Err: err}
		}
	} else if err := q.db.Accounts.CheckModel(ctx, a, job.Model); err != nil {
		return job, failures.FieldError{Field: "model", Err: err}
	}
	if paced(job) && !q.knownModel(ctx, job.Model) {
		return job, failures.FieldError{Field: "model", Err: fmt.Errorf("%w: %s", failures.ErrUnknownModel, job.Model)}
	}
	params := map[string]json.RawMessage{}
	if err := json.Unmarshal(job.Request, &params); err != nil {
		return job, err
	}
	if params == nil {
		params = map[string]json.RawMessage{}
	}
	if provider, ok := q.providers[job.Route()].(CheckProvider); ok {
		if err := provider.Check(ctx, a, job, params); err != nil {
			return job, err
		}
	}
	if err := jobrequest.RoleReferences(&job); err != nil {
		return job, failures.FieldError{Field: "request.references", Err: err}
	}
	q.fitter.FrameVideo(ctx, a.ID, job, params)
	// Radiance makes its own default count unless told.
	if _, set := params["n"]; !set && job.Route() == "image" {
		count, err := q.db.Settings.ImageCount(ctx, a.ID)
		if err != nil {
			return job, err
		}
		params["n"], _ = json.Marshal(count)
	}
	if job.Route() == "image" {
		var count int
		if json.Unmarshal(params["n"], &count) != nil || count < 1 || count > settings.MaxImageCount {
			return job, failures.FieldError{Field: "request.n", Err: fmt.Errorf("%w: choose 1 to %d images", failures.ErrInvalidJob, settings.MaxImageCount)}
		}
	}
	if job.UpscaleAfter != nil {
		if _, err := jobrequest.AfterSize(job.UpscaleAfter.Size); err != nil {
			return job, err
		}
		if !jobrequest.ValidStrength(job.UpscaleAfter.Strength) {
			return job, failures.FieldError{Field: "request.upscaleStrength", Err: fmt.Errorf("%w: choose an upscale strength from 0 to 1", failures.ErrInvalidJob)}
		}
	}
	// Hooks read who asked, such as Chat leaving a prompt Chat wrote unenhanced.
	jobrequest.Attribute(ctx, &job)
	job.AccountID = a.ID
	var err error
	if job.Characters, err = q.db.Jobs.ShownCharacters(ctx, job); err != nil {
		return job, err
	}
	if err := prompthistory.Begin(ctx, q.db.Items, a.ID, &job, params); err != nil {
		return job, err
	}
	_, sized := params["size"]
	if q.prepareHook != nil {
		prompt, negative := prompthistory.Words(params)
		if err := q.prepareHook(asking.ForWork(ctx), a, &job, params); err != nil {
			return job, err
		}
		if !sized {
			q.fitter.FrameEdit(ctx, a.ID, job, params)
		}
		// What a model's Library defaults add beneath the words asked for.
		if with, against := prompthistory.Words(params); job.History.Began() && (with != prompt || against != negative) {
			job.History = job.History.With(provenance.PromptStep{Step: provenance.StepDefaults, Prompt: with, Negative: against})
		}
	}
	if err := q.fitter.Fit(ctx, a, &job, params, sized, batchImages); err != nil {
		return job, err
	}
	if !a.Access.Features["loras"] {
		var prompt string
		_ = json.Unmarshal(params["prompt"], &prompt)
		if hasAdapter(params["lora"]) || hasAdapter(params["loras"]) || strings.Contains(strings.ToLower(prompt), "<lora:") {
			return job, failures.FieldError{Field: "request.loras", Err: accounts.FeatureError("loras")}
		}
	}
	if job.Kind != "upscale" {
		var prompt string
		if json.Unmarshal(params["prompt"], &prompt) != nil || strings.TrimSpace(prompt) == "" {
			return job, failures.FieldError{Field: "request.prompt", Err: fmt.Errorf("%w: describe what you want to create", failures.ErrInvalidJob)}
		}
	}
	if err := q.fitter.CheckWords(ctx, a.ID, job, params); err != nil {
		return job, err
	}
	body, err := json.Marshal(params)
	if err != nil {
		return job, err
	}
	job.Request = body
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
