package compare

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

const maxVariants = 26

type variantInput struct {
	Label    string                     `json:"label,omitempty"`
	Kind     string                     `json:"kind"`
	Provider store.Provider             `json:"provider,omitempty"`
	Model    string                     `json:"model"`
	Settings map[string]json.RawMessage `json:"settings,omitempty"`
}

type runInput struct {
	Title    string         `json:"title,omitempty"`
	Prompt   string         `json:"prompt"`
	SourceID *int64         `json:"sourceId,omitempty"`
	Variants []variantInput `json:"variants,omitempty"`
	Vary     *variation     `json:"vary,omitempty"`
	// MediaIDs compares existing images instead of generating variants.
	MediaIDs []int64 `json:"mediaIds,omitempty"`
}

type submission struct {
	ID     int64   `json:"id"`
	JobIDs []int64 `json:"jobIds"`
}

func (s *service) run(w http.ResponseWriter, r *http.Request, a store.Account) {
	var input runInput
	if !plugin.Decode(w, r, &input) {
		return
	}
	if len(input.MediaIDs) > 0 {
		out, err := s.fromMedia(r.Context(), a, input)
		if respond(w, err) {
			plugin.JSON(w, http.StatusCreated, out)
		}
		return
	}
	out, err := s.create(r.Context(), a, input, nil)
	if respond(w, err) {
		plugin.JSON(w, http.StatusAccepted, out)
	}
}

// fromMedia compares 2 to 26 of the account's images as they are. Each variant keeps its image's
// model and settings, so Again generates them afresh. Without a prompt, the first image's names it.
func (s *service) fromMedia(ctx context.Context, a store.Account, input runInput) (submission, error) {
	input.Title = strings.TrimSpace(input.Title)
	if input.Title == "" {
		input.Title = "Comparison"
	}
	if len(input.Variants) > 0 || input.Vary != nil || input.SourceID != nil || len(input.MediaIDs) < 2 ||
		len(input.MediaIDs) > maxVariants || !store.ValidSelection(input.MediaIDs) || utf8.RuneCountInString(input.Title) > 200 {
		return submission{}, errInput
	}
	items, err := s.Store.VisibleMedia(ctx, a.ID, input.MediaIDs)
	if err != nil {
		return submission{}, err
	}
	prompt := strings.TrimSpace(input.Prompt)
	if prompt == "" {
		prompt = items[0].Prompt
	}
	if len(prompt) > 16384 {
		return submission{}, errInput
	}
	requests := make([]string, len(items))
	for i, item := range items {
		if item.Kind != "image" {
			return submission{}, errInput
		}
		requests[i] = mediaRequest(item)
	}
	out := submission{JobIDs: []int64{}}
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, `INSERT INTO comparisons(account_id,title,prompt,created_at) VALUES (?,?,?,?) RETURNING id`,
			a.ID, input.Title, prompt, time.Now().UnixMilli()).Scan(&out.ID)
		if err != nil {
			return err
		}
		for i, item := range items {
			_, err := tx.ExecContext(ctx, `INSERT INTO comparison_variants(comparison_id,position,label,kind,provider,model,request,media_id)
				VALUES (?,?,'',?,?,?,?,?)`, out.ID, i, item.Kind, queue.ReusedProvider(item.Kind, item.Model), item.Model, requests[i], item.ID)
			if err != nil {
				return err
			}
		}
		return nil
	})
	if err == nil {
		s.changed(a.ID, out.ID, "created")
	}
	return out, err
}

// recreateOn compares one of the account's images with a version of it made on another model at
// its seed, size and prompt.
func (s *service) recreateOn(w http.ResponseWriter, r *http.Request, a store.Account) {
	var input struct {
		MediaID int64  `json:"mediaId"`
		Model   string `json:"model"`
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	ctx := r.Context()
	items, err := s.Store.VisibleMedia(ctx, a.ID, []int64{input.MediaID})
	if !respond(w, err) {
		return
	}
	item, model := items[0], strings.TrimSpace(input.Model)
	if item.Kind != "image" || model == "" || model == item.Model {
		respond(w, errInput)
		return
	}
	settings := map[string]json.RawMessage{}
	if item.Settings.Seed != nil {
		settings["seed"], _ = json.Marshal(*item.Settings.Seed)
	}
	if item.Width > 0 && item.Height > 0 {
		settings["size"], _ = json.Marshal(fmt.Sprintf("%dx%d", item.Width, item.Height))
	}
	job, err := queue.ReuseJob(item, queue.Reuse{Model: model, Settings: settings, Count: 1})
	if !respond(w, err) {
		return
	}
	out := submission{JobIDs: []int64{}}
	err = s.Queue.AdmitBatch(ctx, a, []store.Job{job}, func(ctx context.Context, tx *sql.Tx, jobs []store.Job) error {
		err := tx.QueryRowContext(ctx, `INSERT INTO comparisons(account_id,title,prompt,source_id,created_at) VALUES (?,'Comparison',?,?,?) RETURNING id`,
			a.ID, item.Prompt, item.ID, time.Now().UnixMilli()).Scan(&out.ID)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO comparison_variants(comparison_id,position,label,kind,provider,model,request,media_id)
			VALUES (?,0,'Original',?,?,?,?,?)`, out.ID, item.Kind, queue.ReusedProvider(item.Kind, item.Model), item.Model, mediaRequest(item), item.ID)
		if err != nil {
			return err
		}
		return insertVariants(ctx, tx, &out, 1, []json.RawMessage{job.Request}, jobs, []variantInput{{}})
	})
	if !respond(w, err) {
		return
	}
	s.changed(a.ID, out.ID, "queued")
	created, err := s.one(ctx, a.ID, out.ID)
	if respond(w, err) {
		plugin.JSON(w, http.StatusCreated, created)
	}
}

// mediaRequest is what a variant of existing media records as its request: its settings and prompt.
func mediaRequest(item store.Media) string {
	settings := item.Settings.Fields(item.Kind, queue.ReusedProvider(item.Kind, item.Model))
	settings["prompt"], _ = json.Marshal(item.Prompt)
	request, _ := json.Marshal(settings)
	return string(request)
}

func (s *service) create(ctx context.Context, a store.Account, input runInput, parent *int64) (submission, error) {
	input.Prompt = strings.TrimSpace(input.Prompt)
	input.Title = strings.TrimSpace(input.Title)
	if input.Vary != nil {
		if len(input.Variants) > 0 {
			return submission{}, errInput
		}
		variants, err := input.Vary.variants()
		if err != nil {
			return submission{}, err
		}
		input.Variants, input.Vary = variants, nil
	}
	if input.Title == "" {
		input.Title = "Comparison"
	}
	if input.Prompt == "" || utf8.RuneCountInString(input.Title) > 200 || len(input.Prompt) > 16384 || len(input.Variants) < 2 ||
		(input.SourceID != nil && *input.SourceID <= 0) {
		return submission{}, errInput
	}
	jobs, err := comparisonJobs(input)
	if err != nil {
		return submission{}, err
	}
	asked := requests(jobs)
	out := submission{JobIDs: []int64{}}
	err = s.Queue.AdmitBatch(ctx, a, jobs, func(ctx context.Context, tx *sql.Tx, jobs []store.Job) error {
		err := tx.QueryRowContext(ctx, `INSERT INTO comparisons(account_id,title,prompt,parent_id,source_id,created_at)
			VALUES (?,?,?,?,?,?) RETURNING id`, a.ID, input.Title, input.Prompt, parent, input.SourceID, time.Now().UnixMilli()).Scan(&out.ID)
		if err != nil {
			return err
		}
		return insertVariants(ctx, tx, &out, 0, asked, jobs, input.Variants)
	})
	if err == nil {
		s.changed(a.ID, out.ID, "queued")
	}
	return out, err
}

func (s *service) variants(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "id", "comparison")
	if !ok {
		return
	}
	var input struct {
		Variants []variantInput `json:"variants"`
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	ctx := r.Context()
	base, err := s.template(ctx, a.ID, id)
	if !respond(w, err) {
		return
	}
	base.Variants = input.Variants
	jobs, err := comparisonJobs(base)
	if !respond(w, err) {
		return
	}
	asked := requests(jobs)
	out := submission{ID: id, JobIDs: []int64{}}
	err = s.Queue.AdmitBatch(ctx, a, jobs, func(ctx context.Context, tx *sql.Tx, jobs []store.Job) error {
		var count int
		err := tx.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM comparison_variants WHERE comparison_id=c.id)
			FROM comparisons c WHERE account_id=? AND id=? AND archived_at IS NULL`, a.ID, id).Scan(&count)
		if err != nil {
			return err
		}
		if count+len(jobs) > maxVariants {
			return errConflict
		}
		return insertVariants(ctx, tx, &out, count, asked, jobs, base.Variants)
	})
	if respond(w, err) {
		s.changed(a.ID, id, "variants")
		plugin.JSON(w, http.StatusAccepted, out)
	}
}

func comparisonJobs(input runInput) ([]store.Job, error) {
	if len(input.Variants) == 0 || len(input.Variants) > maxVariants {
		return nil, errInput
	}
	prompt, err := json.Marshal(input.Prompt)
	if err != nil {
		return nil, err
	}
	jobs := make([]store.Job, 0, len(input.Variants))
	for _, variant := range input.Variants {
		if variant.Kind != "image" && variant.Kind != "video" || variant.Provider != "" && variant.Provider != store.ProviderRadiance && variant.Provider != store.ProviderCloud {
			return nil, errInput
		}
		model := strings.TrimSpace(variant.Model)
		if model == "" || len(model) > 256 || utf8.RuneCountInString(variant.Label) > 120 {
			return nil, errInput
		}
		// Each variant makes at most eight results, the composer's count limit.
		var n int
		if raw, ok := variant.Settings["n"]; ok && (json.Unmarshal(raw, &n) != nil || n < 1 || n > 8) {
			return nil, errInput
		}
		params := make(map[string]json.RawMessage, len(variant.Settings)+1)
		params["prompt"] = prompt
		maps.Copy(params, variant.Settings)
		request, err := json.Marshal(params)
		if err != nil {
			return nil, err
		}
		jobs = append(jobs, store.Job{Kind: variant.Kind, Provider: variant.Provider, Model: model, Request: request, ParentID: input.SourceID})
	}
	return jobs, nil
}

// requests are the jobs' requests as asked, which their variants keep to run again, before
// admission moves Studio's settings, such as references, out of them.
func requests(jobs []store.Job) []json.RawMessage {
	out := make([]json.RawMessage, len(jobs))
	for i, job := range jobs {
		out[i] = job.Request
	}
	return out
}

func insertVariants(ctx context.Context, tx *sql.Tx, out *submission, start int, asked []json.RawMessage, jobs []store.Job, variants []variantInput) error {
	for i, job := range jobs {
		_, err := tx.ExecContext(ctx, "INSERT INTO comparison_variants(comparison_id,position,label,kind,provider,model,request,job_id) VALUES (?,?,?,?,?,?,?,?)",
			out.ID, start+i, strings.TrimSpace(variants[i].Label), job.Kind, job.Provider, job.Model, string(asked[i]), job.ID)
		if err != nil {
			return err
		}
		out.JobIDs = append(out.JobIDs, job.ID)
		if err := claim(ctx, tx, out.ID, job.ID); err != nil {
			return err
		}
	}
	return nil
}

// claim marks a job as the comparison's: the comparison asked for the work, and its variants'
// results are one set, made with the first.
func claim(ctx context.Context, tx *sql.Tx, comparison, job int64) error {
	var account int64
	var set *int64
	if err := tx.QueryRowContext(ctx, "SELECT account_id,set_id FROM comparisons WHERE id=?", comparison).Scan(&account, &set); err != nil {
		return err
	}
	if set == nil {
		created, err := store.NewSet(ctx, tx, account, "compare", false)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE comparisons SET set_id=? WHERE id=?", created, comparison); err != nil {
			return err
		}
		set = &created
	}
	_, err := tx.ExecContext(ctx, "UPDATE jobs SET origin='compare', origin_ref=?, set_id=? WHERE id=?", strconv.FormatInt(comparison, 10), *set, job)
	return err
}

// retryVariant runs a variant that failed, was cancelled or was cleared from the queue again, in
// its place. The queue can't retry it, since a fresh job of its own wouldn't join the comparison.
func (s *service) retryVariant(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "id", "comparison")
	if !ok {
		return
	}
	position, err := strconv.Atoi(r.PathValue("position"))
	if err != nil || position < 0 {
		plugin.Problem(w, http.StatusBadRequest, "Invalid variant position")
		return
	}
	ctx := r.Context()
	var job store.Job
	var old *int64
	var request string
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT v.kind,v.provider,v.model,v.request,v.job_id,c.source_id FROM comparison_variants v
			JOIN comparisons c ON c.id=v.comparison_id LEFT JOIN jobs j ON j.id=v.job_id
			WHERE c.account_id=? AND c.id=? AND v.position=? AND c.archived_at IS NULL AND v.media_id IS NULL
			AND (j.status IS NULL OR j.status IN ('failed','cancelled'))`, a.ID, id, position).Scan(&job.Kind, &job.Provider, &job.Model, &request, &old, &job.ParentID)
	})
	if !respond(w, err) {
		return
	}
	job.Request = json.RawMessage(request)
	out := submission{ID: id, JobIDs: []int64{}}
	err = s.Queue.AdmitBatch(ctx, a, []store.Job{job}, func(ctx context.Context, tx *sql.Tx, jobs []store.Job) error {
		result, err := tx.ExecContext(ctx, "UPDATE comparison_variants SET job_id=? WHERE comparison_id=? AND position=? AND job_id IS ?",
			jobs[0].ID, id, position, old)
		if err != nil {
			return err
		}
		if n, err := result.RowsAffected(); err != nil || n != 1 {
			return cmp.Or(err, errConflict)
		}
		// The failed attempt leaves the queue's failed list, as a queue retry's does.
		if _, err := tx.ExecContext(ctx, "UPDATE jobs SET archived_at=? WHERE id=? AND archived_at IS NULL", time.Now().UnixMilli(), old); err != nil {
			return err
		}
		out.JobIDs = append(out.JobIDs, jobs[0].ID)
		return claim(ctx, tx, id, jobs[0].ID)
	})
	if respond(w, err) {
		s.changed(a.ID, id, "variants")
		plugin.JSON(w, http.StatusAccepted, out)
	}
}

func (s *service) again(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "id", "comparison")
	if !ok {
		return
	}
	ctx := r.Context()
	input, err := s.template(ctx, a.ID, id)
	if !respond(w, err) {
		return
	}
	out, err := s.create(ctx, a, input, &id)
	if respond(w, err) {
		plugin.JSON(w, http.StatusAccepted, out)
	}
}

func (s *service) recreate(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "id", "comparison")
	if !ok {
		return
	}
	input, err := s.template(r.Context(), a.ID, id)
	if respond(w, err) {
		plugin.JSON(w, http.StatusOK, input)
	}
}

func (s *service) template(ctx context.Context, account, id int64) (runInput, error) {
	input := runInput{Variants: []variantInput{}}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, `SELECT title,prompt,source_id FROM comparisons
			WHERE account_id=? AND id=? AND archived_at IS NULL`, account, id).Scan(&input.Title, &input.Prompt, &input.SourceID)
		if err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT label,kind,provider,model,request FROM comparison_variants
			WHERE comparison_id=? ORDER BY position`, id)
		if err != nil {
			return err
		}
		input.Variants, err = store.Collect(rows, func(rows *sql.Rows) (variantInput, error) {
			var variant variantInput
			var request string
			if err := rows.Scan(&variant.Label, &variant.Kind, &variant.Provider, &variant.Model, &request); err != nil {
				return variant, err
			}
			if err := json.Unmarshal([]byte(request), &variant.Settings); err != nil {
				return variant, err
			}
			// A prompt comparison keeps each variant's own prompt.
			var prompt string
			if json.Unmarshal(variant.Settings["prompt"], &prompt) == nil && prompt == input.Prompt {
				delete(variant.Settings, "prompt")
			}
			return variant, nil
		})
		return err
	})
	return input, err
}
