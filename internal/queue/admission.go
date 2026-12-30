package queue

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
)

type AccountProvider interface {
	Authorize(context.Context, store.Account, string) error
	Admit(context.Context, *sql.Tx, store.Job) error
}

var ErrInvalidJob = errors.New("Invalid generation request")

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

// expanded is a job as it runs, its request rewritten by the expand hooks and its history up to what
// is sent.
func (q *Queue) expanded(ctx context.Context, job store.Job) (store.Job, error) {
	job.History = job.History.Before()
	params := map[string]json.RawMessage{}
	if err := json.Unmarshal(job.Request, &params); err != nil {
		return job, err
	}
	// Before the rewrite, which would send it to a text model, and after it, as it may add to it.
	if err := q.checkWords(ctx, job.AccountID, job, params); err != nil {
		return job, err
	}
	if q.expandHook == nil {
		return job, nil
	}
	a, err := q.db.EnabledAccount(ctx, job.AccountID)
	if err != nil {
		return job, err
	}
	if err := q.splitClip(ctx, job, params); err != nil {
		return job, err
	}
	if err := q.expandHook(forWork(ctx), a, &job, params); err != nil {
		return job, err
	}
	if err := q.checkWords(ctx, job.AccountID, job, params); err != nil {
		return job, err
	}
	if slices.ContainsFunc(ClipParts(params), func(p ClipPart) bool { return p.Prompt == "" }) {
		return job, Permanent{errUnwrittenParts}
	}
	if job.History.Began() {
		Note(&job, params, store.StepSent, job.Model, "")
	}
	job.Request, err = json.Marshal(params)
	return job, err
}

func (q *Queue) Admit(ctx context.Context, a store.Account, job store.Job) (store.Job, error) {
	jobs := []store.Job{job}
	err := q.admit(ctx, a, jobs, func(jobs []store.Job) ([]store.Job, error) {
		return q.db.CreateJobBatch(ctx, jobs, q.admitJob, nil)
	})
	return jobs[0], err
}

// AdmitBatch commits a card's jobs and links before any provider can start.
func (q *Queue) AdmitBatch(ctx context.Context, a store.Account, jobs []store.Job, link func(context.Context, *sql.Tx, []store.Job) error) error {
	return q.admit(ctx, a, jobs, func(jobs []store.Job) ([]store.Job, error) {
		return q.db.CreateJobBatch(ctx, jobs, q.admitJob, link)
	})
}

// AdmitRecorded admits jobs as AdmitBatch does, with record noting them in the transaction that
// saves them. It returns an error only when none was saved.
func (q *Queue) AdmitRecorded(ctx context.Context, a store.Account, jobs []store.Job, record func(context.Context, *sql.Tx, []store.Job) error) error {
	return q.admit(ctx, a, jobs, func(jobs []store.Job) ([]store.Job, error) {
		return q.db.CreateRecordedJobs(ctx, jobs, q.admitJob, record)
	})
}

// admit prepares the jobs, then checks and saves them in create's one transaction.
func (q *Queue) admit(ctx context.Context, a store.Account, jobs []store.Job, create func([]store.Job) ([]store.Job, error)) error {
	refs, err := q.save(ctx, a, jobs, create)
	if err != nil {
		return err
	}
	q.likeAnimated(ctx, a, jobs, refs)
	return nil
}

// save admits the jobs and starts them, returning the references each was asked with.
func (q *Queue) save(ctx context.Context, a store.Account, jobs []store.Job, create func([]store.Job) ([]store.Job, error)) (refs [][]store.Reference, err error) {
	if err := q.ctx.Err(); err != nil {
		return nil, err
	}
	if slices.ContainsFunc(jobs, paced) {
		q.ensureFleet(ctx)
	}
	batchImages, refused := requestImages(ctx, jobs)
	defer func() {
		if err != nil {
			refused()
		}
	}()
	for i, job := range jobs {
		prepared, err := q.checked(ctx, a, job, batchImages)
		if err != nil {
			return nil, err
		}
		jobs[i] = prepared
	}
	q.creating.Lock()
	defer q.creating.Unlock()
	saved, err := create(jobs)
	if err != nil {
		return nil, err
	}
	refs = make([][]store.Reference, len(jobs))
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
			store.JobFallback.Publish(q.hub.Publish, job.AccountID, job)
		}
		q.publishPrompt(ctx, job)
	}
	return refs, nil
}

// likeAnimated stars the source image when a user animates it, unless it is already liked. Running a
// job again likes nothing, as the picture may have been disliked since.
// Dream's own background video jobs are excluded so Dream never manufactures user verdicts, and so is
// the hidden last frame an extended clip continues from, which nobody sees or chose.
func (q *Queue) likeAnimated(ctx context.Context, a store.Account, jobs []store.Job, refs [][]store.Reference) {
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
			item, err := q.db.Media(ctx, a.ID, id)
			if err != nil || item.Kind != "image" || item.Verdict == "star" || item.Hidden && item.Action == "frame" {
				continue
			}
			_, _, _ = q.Rate(ctx, a, id, &star)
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
		store.PromptChanged.Publish(q.hub.Publish, job.AccountID, record)
	}
}

// checked prepares a job for a provider Studio has.
func (q *Queue) checked(ctx context.Context, a store.Account, job store.Job, batchImages int) (store.Job, error) {
	prepared, err := q.prepare(ctx, a, job, batchImages)
	if err != nil {
		return job, err
	}
	if q.providers[job.Route()] == nil {
		return job, ErrUnknownKind
	}
	return prepared, nil
}

// admitJob runs a job's provider's own checks inside the saving transaction.
func (q *Queue) admitJob(ctx context.Context, tx *sql.Tx, _ int, job store.Job) (store.Job, error) {
	if provider, ok := q.providers[job.Route()].(AccountProvider); ok {
		return job, provider.Admit(ctx, tx, job)
	}
	return job, nil
}

// Check runs every admission check Admit does without queueing, in a transaction it then rolls back.
func (q *Queue) Check(ctx context.Context, a store.Account, job store.Job) error {
	return q.CheckBatch(ctx, a, job, 0)
}

// CheckBatch runs Check on one job of a request making a number of images, which may draft it.
func (q *Queue) CheckBatch(ctx context.Context, a store.Account, job store.Job, images int) error {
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
func (q *Queue) Prepare(ctx context.Context, a store.Account, job store.Job) (store.Job, error) {
	if q.providers[job.Route()] == nil {
		return job, ErrUnknownKind
	}
	return q.prepare(ctx, a, job, 0)
}

func (q *Queue) prepare(ctx context.Context, a store.Account, job store.Job, batchImages int) (store.Job, error) {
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
		if !validStrength(job.UpscaleAfter.Strength) {
			return job, FieldError{"request.upscaleStrength", fmt.Errorf("%w: choose an upscale strength from 0 to 1", ErrInvalidJob)}
		}
	}
	// Hooks read who asked, such as Chat leaving a prompt Chat wrote unenhanced.
	if from, ok := ctx.Value(originKey{}).(jobOrigin); ok && job.Origin == "" {
		job.Origin, job.OriginRef, job.OriginDetail = from.Kind, from.Ref, from.Detail
		if job.SetID == nil && job.Run == "" {
			job.Run = from.run
		}
	}
	job.AccountID = a.ID
	var err error
	if job.Characters, err = q.db.ShownCharacters(ctx, job); err != nil {
		return job, err
	}
	if err := q.begin(ctx, a.ID, &job, params); err != nil {
		return job, err
	}
	_, sized := params["size"]
	if q.prepareHook != nil {
		prompt, negative := words(params)
		if err := q.prepareHook(forWork(ctx), a, &job, params); err != nil {
			return job, err
		}
		if !sized {
			q.frameEdit(ctx, a.ID, job, params)
		}
		// What a model's Library defaults add beneath the words asked for.
		if with, against := words(params); job.History.Began() && (with != prompt || against != negative) {
			job.History = job.History.With(store.PromptStep{Step: store.StepDefaults, Prompt: with, Negative: against})
		}
	}
	if ctx, err := q.withKnownCard(ctx, job.Model); err != nil {
		return job, err
	} else {
		if err := q.validateReferences(ctx, a.ID, job); err != nil {
			return job, FieldError{"request.references", err}
		}
		if err := q.fitSpoken(ctx, a.ID, job, params); err != nil {
			return job, FieldError{"request.references", err}
		}
		if err := q.validateMask(ctx, a.ID, job, params); err != nil {
			return job, FieldError{"request.mask", err}
		}
		if err := q.liftSize(ctx, job, params, sized); err != nil {
			return job, FieldError{"request.size", err}
		}
		if err := q.applyDraftSize(ctx, a, &job, params, batchImages); err != nil {
			return job, err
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
	if err := q.checkWords(ctx, a.ID, job, params); err != nil {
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

// checkWords refuses sexual work that plainly names someone under 18, reading the job's prompt, a
// long clip's prompt for each part, an audio job's instructions (a song's style or how a voice
// sounds) and what its references say, the prompt and caption of what it is made straight from, and the message that asked for it.
func (q *Queue) checkWords(ctx context.Context, account int64, job store.Job, params map[string]json.RawMessage) error {
	var prompt, instructions string
	_ = json.Unmarshal(params["prompt"], &prompt)
	_ = json.Unmarshal(params["instructions"], &instructions)
	asked, _ := ctx.Value(askedKey{}).([]string)
	texts := append([]string{prompt, instructions}, asked...)
	for _, spoken := range store.SpokenOf(params) {
		texts = append(texts, spoken.Text)
	}
	for _, part := range ClipParts(params) {
		texts = append(texts, part.Prompt)
	}
	var sources []int64
	// A picture made again or varied from its words alone isn't made from its parent.
	if job.ParentID != nil && (job.Kind == "upscale" || job.Action == "animate" || job.Action == "edit" || job.Action == "extend") {
		sources = append(sources, *job.ParentID)
	}
	for _, ref := range job.References {
		sources = append(sources, ref.ID)
	}
	items, err := q.db.MediaByID(ctx, account, sources)
	if err != nil {
		return err
	}
	for _, item := range items {
		texts = append(texts, item.Prompt, item.Caption)
	}
	if safety.Refused(texts...) {
		return FieldError{"request.prompt", safety.ErrRefused}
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
// "request.references", so the composer can show the blocker beside it.
type FieldError struct {
	Field string
	Err   error
}

func (e FieldError) Error() string { return e.Err.Error() }
func (e FieldError) Unwrap() error { return e.Err }

type batchKey struct{}

// WithBatch names all the jobs those admitted under ctx run beside, such as the images a comparison
// holds for later, so that they draft alike.
func WithBatch(ctx context.Context, jobs []store.Job) context.Context {
	return context.WithValue(ctx, batchKey{}, jobs)
}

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

type runTitleKey struct{}

// WithRunTitle names the runs queued under ctx whose call gives no title.
func WithRunTitle(ctx context.Context, title string) context.Context {
	return context.WithValue(ctx, runTitleKey{}, title)
}

// RunTitle is the title WithRunTitle gave ctx, or "".
func RunTitle(ctx context.Context) string {
	title, _ := ctx.Value(runTitleKey{}).(string)
	return title
}

type askedKey struct{}

// WithAsked gives the jobs queued under ctx the words they were asked for with, such as the chat
// message, which checkWords reads beside their prompts.
func WithAsked(ctx context.Context, words ...string) context.Context {
	return context.WithValue(ctx, askedKey{}, words)
}
