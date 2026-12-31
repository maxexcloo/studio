package jobs

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// listed is what a job's lists show of its request, read once as the job is saved.
type listed struct {
	prompt, negative, size, aspect, seconds, loras string
	steps, count                                   *int64
	// seed is a number, or the bytes of one too large for a column of them, which reads as text alike.
	seed any
}

func listedOf(request json.RawMessage) listed {
	var r map[string]json.RawMessage
	_ = json.Unmarshal(request, &r)
	text := func(key string) string {
		var s string
		_ = json.Unmarshal(r[key], &s)
		return s
	}
	integer := func(key string) *int64 {
		var n int64
		if json.Unmarshal(r[key], &n) != nil {
			return nil
		}
		return &n
	}
	l := listed{prompt: text("prompt"), negative: text("negative_prompt"), size: text("size"), aspect: text("aspect_ratio"),
		seconds: text("seconds"), steps: cmp.Or(integer("num_inference_steps"), integer("steps")), count: integer("n")}
	if seed := integer("seed"); seed != nil {
		l.seed = *seed
	} else if seed := provenance.Seed(0); json.Unmarshal(r["seed"], &seed) == nil && seed > 0 {
		l.seed = []byte(seed.String())
	}
	// Audio and cloud requests ask for their length as a number of seconds named duration.
	for _, key := range []string{"seconds", "duration"} {
		var seconds json.Number
		if l.seconds == "" && json.Unmarshal(r[key], &seconds) == nil {
			l.seconds = seconds.String()
		}
	}
	var entries []json.RawMessage
	_ = json.Unmarshal(r["loras"], &entries)
	loras := []string{}
	for _, entry := range entries {
		var lora string
		if json.Unmarshal(entry, &lora) == nil {
			loras = append(loras, lora)
		}
	}
	data, _ := json.Marshal(loras)
	l.loras = string(data)
	return l
}

// CreateJobBatch saves jobs as one group in one transaction. admit, when set, checks each job
// before it is inserted and returns the job to insert, which may take another's place. link,
// when set, joins the saved jobs to their Dream card or comparison and marks them linked, since
// those run them again themselves.
func (s *Store) CreateJobBatch(ctx context.Context, jobs []Job, admit func(context.Context, *sql.Tx, int, Job) (Job, error),
	link func(context.Context, *sql.Tx, []Job) error) ([]Job, error) {
	return s.createJobs(ctx, jobs, admit, link, link != nil)
}

// CreateRecordedJobs saves jobs as CreateJobBatch does and has record note them in the same
// transaction, so none is saved without its record. They stay unlinked: whoever records them
// doesn't run them again.
func (s *Store) CreateRecordedJobs(ctx context.Context, jobs []Job, admit func(context.Context, *sql.Tx, int, Job) (Job, error),
	record func(context.Context, *sql.Tx, []Job) error) ([]Job, error) {
	return s.createJobs(ctx, jobs, admit, record, false)
}

func (s *Store) createJobs(ctx context.Context, jobs []Job, admit func(context.Context, *sql.Tx, int, Job) (Job, error),
	record func(context.Context, *sql.Tx, []Job) error, linked bool) ([]Job, error) {
	saved := make([]Job, 0, len(jobs))
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		now := time.Now().UnixMilli()
		for i, job := range jobs {
			job.CreatedAt = now
			if admit != nil {
				var err error
				if job, err = admit(ctx, tx, i, job); err != nil {
					return err
				}
				job.CreatedAt = now
			}
			// A job naming its run joins that run's group instead.
			if i > 0 && job.GroupID == 0 && job.Run == "" {
				job.GroupID = saved[0].GroupID
			}
			result, err := insertJob(ctx, tx, job, linked)
			if err != nil {
				return err
			}
			saved = append(saved, result)
		}
		if err := lineUp(ctx, tx, saved); err != nil {
			return err
		}
		if record == nil {
			return nil
		}
		return record(ctx, tx, saved)
	})
	return saved, err
}

// insertJob saves a queued job with its references, unless its parent is gone. Its place in line is
// left for lineUp, once every job of its batch is saved.
func insertJob(ctx context.Context, tx *sql.Tx, j Job, linked bool) (Job, error) {
	now := j.CreatedAt
	if now == 0 {
		now = time.Now().UnixMilli()
	}
	j.Origin = cmp.Or(j.Origin, provenance.OriginComposer)
	if j.SetID == nil && j.Run != "" {
		set, err := items.NamedSet(ctx, tx, j.AccountID, j.Origin, j.Run, now)
		if err != nil {
			return Job{}, err
		}
		j.SetID = &set
		// What one run queues across several calls is one group. A chat's is one for each model, so
		// Activity can pause, stop, move or speed up each by itself; a job that switched model stays
		// in the group it was asked in.
		if j.GroupID == 0 {
			err = tx.QueryRowContext(ctx, `SELECT coalesce(group_id, id) FROM jobs WHERE account_id = ? AND set_id = ?
				AND (? <> 'chat' OR model = ? AND (group_id IS NULL OR fallback = '')) ORDER BY id LIMIT 1`,
				j.AccountID, set, j.Origin, j.Model).Scan(&j.GroupID)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return Job{}, err
			}
		}
	}
	if j.SetID != nil && (j.SetTitle != "" || j.SetNotes != "") {
		if _, err := tx.ExecContext(ctx, "UPDATE sets SET title = iif(title = '', ?, title), notes = iif(notes = '', ?, notes) WHERE account_id = ? AND id = ?",
			j.SetTitle, j.SetNotes, j.AccountID, *j.SetID); err != nil {
			return Job{}, err
		}
	}
	l := listedOf(j.Request)
	triggers := []byte("{}")
	if len(j.LoRATriggers) > 0 {
		var err error
		if triggers, err = json.Marshal(j.LoRATriggers); err != nil {
			return j, err
		}
	}
	var upscale UpscaleAfter
	if j.UpscaleAfter != nil {
		upscale = *j.UpscaleAfter
	}
	addOns := addOnsColumn(j.EnhanceAddOns)
	characters, err := json.Marshal(append([]int64{}, j.Characters...))
	if err != nil {
		return j, err
	}
	aside, err := json.Marshal(append([]string{}, j.SetAside...))
	if err != nil {
		return j, err
	}
	var id int64
	if err := tx.QueryRowContext(ctx, `
		INSERT INTO jobs (account_id, kind, provider, model, request, parent_id, status, created_at, updated_at, set_id, linked, group_id,
			origin, origin_detail, origin_ref, action, fallback, lora_triggers, upscale_after, upscale_model, upscale_size, upscale_strength, enhance, enhance_add_ons, retry_attempts, prompt,
			negative_prompt, size, aspect_ratio, seconds, seed, steps, count, loras, result_title, retry_of, speed, draft, prompt_history, characters, set_aside)
		SELECT ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, nullif(?, 0), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, nullif(?, 0), ?, ?, ?, ?, ?
		WHERE ? IS NULL OR EXISTS (SELECT 1 FROM media WHERE id = ? AND account_id = ? AND deleted_at IS NULL)
		RETURNING id`, j.AccountID, j.Kind, cmp.Or(j.Provider, provenance.ProviderRadiance), j.Model, string(j.Request), j.ParentID, now, now, j.SetID, linked, j.GroupID,
		j.Origin, j.OriginDetail, j.OriginRef, j.Action, j.Fallback, string(triggers), j.UpscaleAfter != nil, upscale.Model, upscale.Size, upscale.Strength, j.Enhance, addOns, j.RetryAttempts, l.prompt, l.negative,
		l.size, l.aspect, l.seconds, l.seed, l.steps, l.count, l.loras, j.ResultTitle, j.RetryOf, j.Speed, j.Draft, j.History.Column(), string(characters), string(aside),
		j.ParentID, j.ParentID, j.AccountID).Scan(&id); err != nil {
		return j, err
	}
	for i, ref := range j.References {
		if _, err := tx.ExecContext(ctx, "INSERT INTO job_references(job_id, position, media_id, role, muted) VALUES (?, ?, ?, ?, ?)",
			id, i, ref.ID, ref.Role, ref.Muted); err != nil {
			return j, err
		}
	}
	if err := groupJob(ctx, tx, id); err != nil {
		return j, err
	}
	return scanJob(tx.QueryRowContext(ctx, "SELECT "+jobsColumns+" FROM jobs"+jobSets+"WHERE id = ?", id))
}

// addOnsColumn is a job's Enhance add-ons as stored: NULL when it follows the defaults.
func addOnsColumn(addOns []string) any {
	if addOns == nil {
		return nil
	}
	data, _ := json.Marshal(addOns)
	return string(data)
}
