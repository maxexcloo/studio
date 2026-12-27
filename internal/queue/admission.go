package queue

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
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

// expanded is a job with its request rewritten as it is about to run. A refusal here also refuses
// the rest of the turn that asked for the job.
func (q *Queue) expanded(ctx context.Context, job store.Job) (store.Job, error) {
	expanded, err := q.expand(ctx, job)
	if errors.Is(err, safety.ErrRefused) {
		q.refusals.add(store.Origin{Kind: job.Origin, Ref: job.OriginRef}, job.Turn)
	}
	return expanded, err
}

func (q *Queue) expand(ctx context.Context, job store.Job) (store.Job, error) {
	params := map[string]json.RawMessage{}
	if err := json.Unmarshal(job.Request, &params); err != nil {
		return job, err
	}
	// Before the rewrite, so no writer is given what admission would refuse, and after it, as it may
	// have added to the prompt.
	if err := q.checkAdults(ctx, job.AccountID, job, params); err != nil {
		return job, err
	}
	if q.expandHook == nil {
		return job, nil
	}
	a, err := q.db.EnabledAccount(ctx, job.AccountID)
	if err != nil {
		return job, err
	}
	if err := q.expandHook(forWork(ctx), a, &job, params); err != nil {
		return job, err
	}
	if err := q.checkAdults(ctx, job.AccountID, job, params); err != nil {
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

// admit prepares the jobs, then checks and saves them in one transaction.
func (q *Queue) admit(ctx context.Context, a store.Account, jobs []store.Job, link func(context.Context, *sql.Tx, []store.Job) error) error {
	if err := q.ctx.Err(); err != nil {
		return err
	}
	if slices.ContainsFunc(jobs, paced) {
		q.ensureFleet(ctx)
	}
	batchImages := batchImageCount(jobs)
	for i, job := range jobs {
		prepared, err := q.checked(ctx, a, job, batchImages)
		if err != nil {
			return err
		}
		jobs[i] = prepared
	}
	q.creating.Lock()
	defer q.creating.Unlock()
	saved, err := q.db.CreateJobBatch(ctx, jobs, q.admitJob, link)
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
			store.JobFallback.Publish(q.hub.Publish, job.AccountID, job)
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
				store.MediaVerdict.Publish(q.hub.Publish, job.AccountID, updated)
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
		store.PromptChanged.Publish(q.hub.Publish, job.AccountID, record)
	}
}

// checked prepares a job for a provider Studio has. Once a chat's turn has asked for something the
// adults-only check refuses, the rest of that turn is refused too, however it is reworded. A client
// that names no turn is held to it for a while instead, for anything either side of that check knows.
func (q *Queue) checked(ctx context.Context, a store.Account, job store.Job, batchImages int) (store.Job, error) {
	from, run := From(ctx), Run(ctx)
	at, refused := q.refusals.when(from, run)
	if refused && run != "" {
		return job, FieldError{"request.prompt", safety.ErrRefused}
	}
	if run != "" {
		job.Turn = run
	}
	prepared, err := q.prepare(ctx, a, job, batchImages)
	if err != nil {
		q.Refused(ctx, err)
		return job, err
	}
	if refused && time.Since(at) < refusalStands {
		var params map[string]json.RawMessage
		if err := json.Unmarshal(prepared.Request, &params); err != nil {
			return job, err
		}
		texts, explicit, err := q.words(ctx, a.ID, prepared, params)
		if err != nil {
			return job, err
		}
		if explicit || safety.Sexual(texts...) || safety.Young(texts...) {
			return job, FieldError{"request.prompt", safety.ErrRefused}
		}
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
	prepared, err := q.checked(ctx, a, job, 0)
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
	}
	// Hooks read who asked, such as Chat leaving a prompt Chat wrote unenhanced.
	if from, ok := ctx.Value(originKey{}).(jobOrigin); ok && job.Origin == "" {
		job.Origin, job.OriginRef, job.OriginDetail = from.Kind, from.Ref, from.Detail
		if job.SetID == nil && job.Run == "" {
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
	if ctx, err := q.withKnownCard(ctx, job.Model); err != nil {
		return job, err
	} else {
		if err := q.validateReferences(ctx, a.ID, job); err != nil {
			return job, FieldError{"request.references", err}
		}
		if err := q.validateMask(ctx, a.ID, job, params); err != nil {
			return job, FieldError{"request.mask", err}
		}
		if err := q.applyDraftSize(ctx, a, job, params, batchImages); err != nil {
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
	if err := q.checkAdults(ctx, a.ID, job, params); err != nil {
		return job, err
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

// checkAdults refuses a job whose words together sexualise anyone not clearly an adult. An
// uncensored model or LoRA counts as sexual by itself. Nothing turns the check off, and its refusal
// never runs again.
func (q *Queue) checkAdults(ctx context.Context, account int64, job store.Job, params map[string]json.RawMessage) error {
	texts, explicit, err := q.words(ctx, account, job, params)
	if err != nil {
		return err
	}
	if explicit && safety.Young(texts...) || safety.Refused(texts...) {
		return FieldError{"request.prompt", safety.ErrRefused}
	}
	return nil
}

// words are a job's for the adults-only check: every text in its request but the negative prompt,
// the title and notes its results are given, its LoRAs' and model's Library records, what its
// sources and everything they came from say of themselves, and the words it was asked for with,
// which its prompt may leave out. explicit says its model, one of that pool's members or a LoRA is
// marked uncensored.
func (q *Queue) words(ctx context.Context, account int64, job store.Job, params map[string]json.RawMessage) (texts []string, explicit bool, err error) {
	texts = []string{job.ResultTitle, job.SetTitle, job.SetNotes}
	for key, raw := range params {
		if !unread[key] {
			texts = appendTexts(texts, key, raw)
		}
	}
	for _, words := range job.LoRATriggers {
		texts = append(texts, words...)
	}
	var prompt string
	_ = json.Unmarshal(params["prompt"], &prompt)
	var loras []string
	for _, lora := range store.LoRAsOf(params) {
		loras = append(loras, lora.Name)
	}
	for _, match := range promptLoRA.FindAllStringSubmatch(prompt, -1) {
		loras = append(loras, match[1])
	}
	models := []string{job.Model}
	if paced(job) {
		q.ensureFleet(ctx)
		q.mu.Lock()
		if q.view != nil {
			models = append(models, q.view.cards[job.Model].Pool...)
		}
		q.mu.Unlock()
	}
	resources, explicit, err := q.db.Resources(ctx, models, loras)
	if err != nil {
		return nil, false, err
	}
	sources := make([]int64, 0, len(job.References)+1)
	if job.ParentID != nil {
		sources = append(sources, *job.ParentID)
	}
	for _, ref := range job.References {
		sources = append(sources, ref.ID)
	}
	lineage, err := q.db.LineageText(ctx, account, sources)
	if err != nil {
		return nil, false, err
	}
	return slices.Concat(texts, resources, lineage, Asked(ctx)), explicit, nil
}

// unread are the request fields that never describe what is shown: what to keep out, and pictures,
// sizes and settings.
var unread = map[string]bool{"negative_prompt": true, "mask": true, "mask_crop": true, "images": true, "image": true, "filename": true, "size": true, "background": true, "boundary": true}

// promptLoRA is a LoRA named inside a prompt.
var promptLoRA = regexp.MustCompile(`(?i)<lora:([^:>]+)`)

// inline is media sent inside a request, whose base64 is no words.
var inline = regexp.MustCompile(`^data:(?:audio|image|video)/[\w.+-]+;base64,[A-Za-z0-9+/]+=*$`)

// appendTexts adds every string inside a request value, leaving out media sent inline.
func appendTexts(texts []string, key string, raw json.RawMessage) []string {
	var value any
	if json.Unmarshal(raw, &value) != nil {
		return texts
	}
	var walk func(string, any)
	walk = func(key string, v any) {
		switch v := v.(type) {
		case string:
			if key == "prompt" || key == "lyrics" || !inline.MatchString(v) {
				texts = append(texts, v)
			}
		case []any:
			for _, item := range v {
				walk(key, item)
			}
		case map[string]any:
			for key, item := range v {
				if !unread[key] {
					walk(key, item)
				}
			}
		}
	}
	walk(key, value)
	return texts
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

type askedKey struct{}

// WithAsked adds the words the jobs queued under ctx were asked for with, such as what a person
// wrote in a chat, for the adults-only check.
func WithAsked(ctx context.Context, words ...string) context.Context {
	return context.WithValue(ctx, askedKey{}, slices.Concat(Asked(ctx), words))
}

// Asked is the words WithAsked gave ctx.
func Asked(ctx context.Context) []string {
	words, _ := ctx.Value(askedKey{}).([]string)
	return words
}
