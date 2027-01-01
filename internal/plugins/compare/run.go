package compare

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/tools"
)

// variantLetter names a 0-based variant position as A..Z, AA..AZ, BA...
func variantLetter(i int) string {
	var out []byte
	for n := i + 1; n > 0; {
		n--
		out = append(out, byte('A'+n%26))
		n /= 26
	}
	for l, r := 0, len(out)-1; l < r; l, r = l+1, r-1 {
		out[l], out[r] = out[r], out[l]
	}
	return string(out)
}

// parseVariantLetter parses a variant letter (A..Z, AA..AZ, ...) back to its 0-based position.
func parseVariantLetter(raw string) (int, bool) {
	s := strings.ToUpper(strings.TrimSpace(raw))
	if s == "" {
		return 0, false
	}
	n := 0
	for i := range len(s) {
		c := s[i]
		if c < 'A' || c > 'Z' {
			return 0, false
		}
		n = n*26 + int(c-'A') + 1
	}
	return n - 1, true
}

// variantInput is one side of a comparison. Its settings hold a prompt only when it has its own.
type variantInput struct {
	Label    string              `json:"label,omitempty"`
	Kind     string              `json:"kind"`
	Provider provenance.Provider `json:"provider,omitempty"`
	Model    string              `json:"model"`
	Settings jobs.JobInput       `json:"settings,omitzero"`
}

type runInput struct {
	Title    string         `json:"title,omitempty"`
	Prompt   string         `json:"prompt"`
	SourceID *int64         `json:"sourceId,omitempty"`
	Variants []variantInput `json:"variants,omitempty"`
	Vary     *variation     `json:"vary,omitempty"`
	// Matrix runs every prompt on every model, instead of variants or one axis to vary.
	Matrix *matrix `json:"matrix,omitempty"`
	// MediaIDs compares existing images instead of generating variants, or beside them.
	MediaIDs []int64 `json:"mediaIds,omitempty"`
}

type submission struct {
	ID     int64   `json:"id"`
	JobIDs []int64 `json:"jobIds"`
}

func (s *service) run(ctx context.Context, a accounts.Account, input runInput) (submission, error) {
	if len(input.MediaIDs) > 0 && len(input.Variants) == 0 && input.Vary == nil {
		out, err := s.fromMedia(ctx, a, input)
		return out, plugin.Missing(err, notFound)
	}
	input.resolveWildcards()
	out, err := s.create(ctx, a, input, nil)
	return out, plugin.Missing(err, notFound)
}

// resolveWildcards picks the options of the prompts' {a|b|c} wildcards, the same for every side, so
// only what is compared differs.
func (in *runInput) resolveWildcards() {
	draw := rand.Uint64()
	resolve := func(prompt string) string {
		return prompts.Wildcards(prompt, 1, rand.New(rand.NewPCG(draw, 0)))[0]
	}
	in.Prompt = resolve(in.Prompt)
	for i := range in.Variants {
		in.Variants[i].Settings.Prompt = resolve(in.Variants[i].Settings.Prompt)
	}
	if in.Matrix != nil {
		for i, prompt := range in.Matrix.Prompts {
			in.Matrix.Prompts[i] = resolve(prompt)
		}
	}
	if in.Vary == nil {
		return
	}
	in.Vary.Base.Settings.Prompt = resolve(in.Vary.Base.Settings.Prompt)
	if in.Vary.Axis == "prompt" {
		for i, raw := range in.Vary.Values {
			var prompt string
			if json.Unmarshal(raw, &prompt) == nil {
				in.Vary.Values[i], _ = json.Marshal(resolve(prompt))
			}
		}
	}
}

// fromMedia compares 2 or more of the account's images as they are. Each variant keeps its image's
// model and settings, so Again generates them afresh. Without a prompt, the first image's names it.
func (s *service) fromMedia(ctx context.Context, a accounts.Account, input runInput) (submission, error) {
	input.Title = strings.TrimSpace(input.Title)
	if input.Title == "" {
		input.Title = "Comparison"
	}
	if len(input.Variants) > 0 || input.Vary != nil || input.Matrix != nil || input.SourceID != nil || len(input.MediaIDs) < 2 ||
		!items.ValidSelection(input.MediaIDs) || utf8.RuneCountInString(input.Title) > 200 {
		return submission{}, errInput
	}
	listed, err := s.Store.Items.VisibleMedia(ctx, a.ID, input.MediaIDs)
	if err != nil {
		return submission{}, err
	}
	// An image and its upscaled copy are one item.
	if len(listed) < 2 {
		return submission{}, plugin.InputError("Choose 2 or more different images")
	}
	prompt := strings.TrimSpace(input.Prompt)
	if prompt == "" {
		prompt = listed[0].Prompt
	}
	if len(prompt) > 16384 {
		return submission{}, errInput
	}
	if slices.ContainsFunc(listed, func(item items.Media) bool { return item.Kind != "image" }) {
		return submission{}, errInput
	}
	out := submission{JobIDs: []int64{}}
	var created bool
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		// The same images compared again open their earlier comparison.
		ids := make([]string, len(listed))
		for i, item := range listed {
			ids[i] = strconv.FormatInt(item.ID, 10)
		}
		err := tx.QueryRowContext(ctx, `SELECT c.id FROM comparisons c WHERE c.account_id = ? AND c.archived_at IS NULL AND c.parent_id IS NULL
			AND c.source_id IS NULL AND (SELECT group_concat(coalesce(media_id, ''), ',') FROM
			(SELECT media_id FROM comparison_variants WHERE comparison_id = c.id ORDER BY position)) = ?
			ORDER BY c.id DESC LIMIT 1`, a.ID, strings.Join(ids, ",")).Scan(&out.ID)
		if err == nil || !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		created = true
		err = tx.QueryRowContext(ctx, `INSERT INTO comparisons(account_id,title,prompt,created_at) VALUES (?,?,?,?) RETURNING id`,
			a.ID, input.Title, prompt, time.Now().UnixMilli()).Scan(&out.ID)
		if err != nil {
			return err
		}
		return s.insertMedia(ctx, tx, out.ID, listed)
	})
	if err == nil && created {
		s.changed(a.ID, out.ID, "created")
	}
	return out, err
}

// insertMedia adds existing items as a new comparison's first variants.
func (s *service) insertMedia(ctx context.Context, tx *sql.Tx, id int64, items []items.Media) error {
	for i, item := range items {
		_, err := tx.ExecContext(ctx, `INSERT INTO comparison_variants(comparison_id,position,label,kind,provider,model,request,media_id)
			VALUES (?,?,'',?,?,?,?,?)`, id, i, item.Kind, s.Queue.ProviderOf(item.Kind, item.Model), item.Model, mediaRequest(item), item.ID)
		if err != nil {
			return err
		}
	}
	return nil
}

// mediaRequest is what a variant of existing media records as its request: its settings and prompt.
func mediaRequest(item items.Media) string {
	in := jobs.JobInput{Settings: item.Settings, Prompt: item.Prompt}
	in.Served, in.Sent, in.SentNegative = "", "", ""
	request, _ := json.Marshal(in)
	return string(request)
}

func (s *service) create(ctx context.Context, a accounts.Account, input runInput, parent *int64) (submission, error) {
	input.Prompt = strings.TrimSpace(input.Prompt)
	input.Title = strings.TrimSpace(input.Title)
	if input.Vary != nil {
		if len(input.Variants) > 0 || input.Matrix != nil {
			return submission{}, errInput
		}
		variants, err := input.Vary.variants(s.Queue.ProviderOf)
		if err != nil {
			return submission{}, err
		}
		input.Variants, input.Vary = variants, nil
	}
	first := len(input.Variants)
	held := input.Matrix != nil
	if held {
		if len(input.Variants) > 0 {
			return submission{}, errInput
		}
		variants, scouted, err := input.Matrix.variants(s.Queue.ProviderOf)
		if err != nil {
			return submission{}, err
		}
		input.Prompt = cmp.Or(input.Prompt, strings.TrimSpace(input.Matrix.Prompts[0]))
		input.Variants, input.Matrix, first = variants, nil, scouted
	}
	if input.Title == "" {
		input.Title = "Comparison"
	}
	if input.Prompt == "" || utf8.RuneCountInString(input.Title) > 200 || len(input.Prompt) > 16384 ||
		len(input.Variants) == 0 || len(input.Variants)+len(input.MediaIDs) < 2 || len(input.MediaIDs) > 0 && held || (input.SourceID != nil && *input.SourceID <= 0) {
		return submission{}, errInput
	}
	batch, asked, err := comparisonJobs(input)
	if err != nil {
		return submission{}, err
	}
	if err := tools.WantedJobs(ctx, s.Services, a, batch); err != nil {
		return submission{}, err
	}
	var listed []items.Media
	if len(input.MediaIDs) > 0 {
		if !items.ValidSelection(input.MediaIDs) {
			return submission{}, errInput
		}
		if listed, err = s.Store.Items.VisibleMedia(ctx, a.ID, input.MediaIDs); err != nil {
			return submission{}, err
		}
		if slices.ContainsFunc(listed, func(item items.Media) bool { return item.Kind != input.Variants[0].Kind }) {
			return submission{}, errInput
		}
	}
	out := submission{JobIDs: []int64{}}
	err = s.Queue.AdmitBatch(jobrequest.WithBatch(ctx, batch), a, batch[:first], func(ctx context.Context, tx *sql.Tx, jobs []jobs.Job) error {
		err := tx.QueryRowContext(ctx, `INSERT INTO comparisons(account_id,title,prompt,parent_id,source_id,created_at)
			VALUES (?,?,?,?,?,?) RETURNING id`, a.ID, input.Title, input.Prompt, parent, input.SourceID, time.Now().UnixMilli()).Scan(&out.ID)
		if err != nil {
			return err
		}
		if err := s.insertMedia(ctx, tx, out.ID, listed); err != nil {
			return err
		}
		if err := insertVariants(ctx, tx, &out, len(listed), asked, jobs, input.Variants); err != nil {
			return err
		}
		return hold(ctx, tx, out.ID, first, asked[first:], input.Variants[first:])
	})
	if err == nil {
		s.changed(a.ID, out.ID, "queued")
	}
	return out, err
}

type variantsForm struct {
	named
	Variants []variantInput `json:"variants"`
}

func (s *service) variants(ctx context.Context, a accounts.Account, in variantsForm) (submission, error) {
	base, err := s.template(ctx, a.ID, in.ID)
	if err != nil {
		return submission{}, plugin.Missing(err, notFound)
	}
	base.Variants = in.Variants
	batch, asked, err := comparisonJobs(base)
	if err != nil {
		return submission{}, err
	}
	if err := tools.WantedJobs(ctx, s.Services, a, batch); err != nil {
		return submission{}, err
	}
	out := submission{ID: in.ID, JobIDs: []int64{}}
	err = s.Queue.AdmitBatch(ctx, a, batch, func(ctx context.Context, tx *sql.Tx, jobs []jobs.Job) error {
		var count int
		err := tx.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM comparison_variants WHERE comparison_id=c.id)
			FROM comparisons c WHERE account_id=? AND id=? AND archived_at IS NULL`, a.ID, in.ID).Scan(&count)
		if err != nil {
			return err
		}
		return insertVariants(ctx, tx, &out, count, asked, jobs, base.Variants)
	})
	if err == nil {
		s.changed(a.ID, in.ID, "variants")
	}
	return out, plugin.Missing(err, notFound)
}

// comparisonJobs are the variants' jobs and the inputs they asked for, with the shared prompt
// where a variant has none of its own, which the variants keep to run again.
func comparisonJobs(input runInput) ([]jobs.Job, []jobs.JobInput, error) {
	if len(input.Variants) == 0 {
		return nil, nil, errInput
	}
	batch := make([]jobs.Job, 0, len(input.Variants))
	asked := make([]jobs.JobInput, 0, len(input.Variants))
	for _, variant := range input.Variants {
		if variant.Kind != "image" && variant.Kind != "video" || variant.Provider != "" && variant.Provider != provenance.ProviderRadiance && variant.Provider != provenance.ProviderCloud {
			return nil, nil, errInput
		}
		model := strings.TrimSpace(variant.Model)
		if model == "" || len(model) > 256 || utf8.RuneCountInString(variant.Label) > 120 {
			return nil, nil, errInput
		}
		in := variant.Settings
		if in.Count != nil && (*in.Count < 1 || *in.Count > settings.MaxImageCount) {
			return nil, nil, errInput
		}
		in.Prompt = cmp.Or(in.Prompt, input.Prompt)
		job := in.Job(variant.Kind, variant.Provider)
		job.Model, job.ParentID, job.Origin = model, input.SourceID, "compare"
		batch, asked = append(batch, job), append(asked, in)
	}
	return batch, asked, nil
}

func insertVariants(ctx context.Context, tx *sql.Tx, out *submission, start int, asked []jobs.JobInput, jobs []jobs.Job, variants []variantInput) error {
	for i, job := range jobs {
		request, err := json.Marshal(asked[i])
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO comparison_variants(comparison_id,position,label,kind,provider,model,request,job_id) VALUES (?,?,?,?,?,?,?,?)",
			out.ID, start+i, strings.TrimSpace(variants[i].Label), job.Kind, job.Provider, job.Model, string(request), job.ID)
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
		created, err := items.NewSet(ctx, tx, account, "compare", false)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE comparisons SET set_id=? WHERE id=?", created, comparison); err != nil {
			return err
		}
		set = &created
	}
	return jobs.Join(ctx, tx, job, "compare", strconv.FormatInt(comparison, 10), *set)
}

type variantPosition struct {
	named
	Position string `json:"-" path:"position"`
}

// retryVariant runs a variant that failed, was cancelled or was cleared from the queue again, in
// its place. The queue can't retry it, since a fresh job of its own wouldn't join the comparison.
func (s *service) retryVariant(ctx context.Context, a accounts.Account, in variantPosition) (submission, error) {
	position, err := strconv.Atoi(in.Position)
	if err != nil || position < 0 {
		return submission{}, plugin.ToolError{Message: "Invalid variant position"}
	}
	var kind, model, request, size, resolution string
	var provider provenance.Provider
	var old, source *int64
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT v.kind,v.provider,v.model,v.request,v.job_id,c.source_id,
			coalesce(j.request->>'$.size',''),coalesce(j.request->>'$.resolution','') FROM comparison_variants v
			JOIN comparisons c ON c.id=v.comparison_id LEFT JOIN jobs j ON j.id=v.job_id
			WHERE c.account_id=? AND c.id=? AND v.position=? AND c.archived_at IS NULL AND v.media_id IS NULL AND NOT v.held
			AND (j.status IS NULL OR j.status IN ('failed','cancelled'))`, a.ID, in.ID, position).Scan(&kind, &provider, &model, &request, &old, &source, &size, &resolution)
	})
	if err != nil {
		return submission{}, plugin.Missing(err, notFound)
	}
	var asked jobs.JobInput
	if err := json.Unmarshal([]byte(request), &asked); err != nil {
		return submission{}, err
	}
	// One drafted with its comparison stays the size of the rest.
	asked.Size, asked.Resolution = cmp.Or(size, asked.Size), cmp.Or(resolution, asked.Resolution)
	job := asked.Job(kind, provider)
	job.Model, job.ParentID, job.Origin = model, source, "compare"
	if err := tools.WantedJobs(ctx, s.Services, a, []jobs.Job{job}); err != nil {
		return submission{}, err
	}
	if old != nil {
		failed, err := s.Store.Jobs.Job(ctx, a.ID, *old)
		if err != nil {
			return submission{}, err
		}
		job.Draft = failed.Draft
	}
	out := submission{ID: in.ID, JobIDs: []int64{}}
	err = s.Queue.AdmitBatch(ctx, a, []jobs.Job{job}, func(ctx context.Context, tx *sql.Tx, admitted []jobs.Job) error {
		result, err := tx.ExecContext(ctx, `UPDATE comparison_variants SET job_id=?
			WHERE comparison_id=? AND position=? AND job_id IS ?
			AND EXISTS (SELECT 1 FROM comparisons WHERE id=? AND account_id=? AND archived_at IS NULL)`,
			admitted[0].ID, in.ID, position, old, in.ID, a.ID)
		if err != nil {
			return err
		}
		if n, err := result.RowsAffected(); err != nil || n != 1 {
			return cmp.Or(err, errConflict)
		}
		// The failed attempt leaves the queue's failed list, as a queue retry's does.
		if old != nil {
			if err := jobs.SetAside(ctx, tx, *old); err != nil {
				return err
			}
		}
		out.JobIDs = append(out.JobIDs, admitted[0].ID)
		return claim(ctx, tx, in.ID, admitted[0].ID)
	})
	if err == nil {
		s.changed(a.ID, in.ID, "variants")
	}
	return out, plugin.Missing(err, notFound)
}

func (s *service) again(ctx context.Context, a accounts.Account, in named) (submission, error) {
	input, err := s.recreate(ctx, a, in)
	if err != nil {
		return submission{}, err
	}
	out, err := s.create(ctx, a, input, &in.ID)
	return out, plugin.Missing(err, notFound)
}

func (s *service) recreate(ctx context.Context, a accounts.Account, in named) (runInput, error) {
	input, err := s.template(ctx, a.ID, in.ID)
	return input, plugin.Missing(err, notFound)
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
			WHERE comparison_id=? AND NOT held ORDER BY position`, id)
		if err != nil {
			return err
		}
		input.Variants, err = database.Collect(rows, func(rows *sql.Rows) (variantInput, error) {
			var variant variantInput
			var request string
			if err := rows.Scan(&variant.Label, &variant.Kind, &variant.Provider, &variant.Model, &request); err != nil {
				return variant, err
			}
			if err := json.Unmarshal([]byte(request), &variant.Settings); err != nil {
				return variant, err
			}
			// A prompt comparison keeps each variant's own prompt.
			if variant.Settings.Prompt == input.Prompt {
				variant.Settings.Prompt = ""
			}
			return variant, nil
		})
		return err
	})
	return input, err
}
