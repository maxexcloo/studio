package store

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"strconv"
	"time"
)

type Job struct {
	ResultSet     string `json:"setId,omitempty"`
	QueuePosition int    `json:"queuePosition"`
	// GroupID joins jobs admitted together; a lone job is its own group.
	GroupID   int64  `json:"groupId"`
	StagedSet string `json:"-"`
	Retryable bool   `json:"retryable"`
	// RetryAt is when Studio runs a failed job again by itself, in Unix milliseconds; unset when it won't.
	RetryAt int64 `json:"retryAt,omitempty"`
	// Origin, OriginRef and OriginDetail say who asked for the work, as on Media, which its results keep.
	Origin       string `json:"origin"`
	OriginRef    string `json:"originRef,omitempty"`
	OriginDetail string `json:"originDetail,omitempty"`
	// Action is what the work does to its parent, one of Actions, which its results keep.
	Action string `json:"action,omitempty"`
	// Fallback says why a cloud job ran on a local model instead, such as "Cloud limit reached,
	// ran locally on qwen-image". The request's fallbackFrom holds it.
	Fallback       string             `json:"fallback,omitempty"`
	ID             int64              `json:"id"`
	AccountID      int64              `json:"-"`
	Kind           string             `json:"kind"`
	Provider       Provider           `json:"provider"`
	Model          string             `json:"model"`
	Prompt         string             `json:"prompt,omitempty"`
	RequestSummary *JobRequestSummary `json:"requestSummary,omitempty"`
	Request        json.RawMessage    `json:"-"`
	ParentID       *int64             `json:"parentId,omitempty"`
	Status         string             `json:"status"`
	Progress       int                `json:"progress"`
	Error          string             `json:"error,omitempty"`
	RadianceID     string             `json:"-"`
	ResultIDs      []int64            `json:"-"`
	Results        []JobResult        `json:"results"`
	CreatedAt      int64              `json:"createdAt"`
	UpdatedAt      int64              `json:"updatedAt"`
}

// Route is the key a job's provider plugin is registered under: the kind, prefixed by the
// provider unless it is Radiance.
func (j Job) Route() string {
	if j.Provider == "" || j.Provider == ProviderRadiance {
		return j.Kind
	}
	return string(j.Provider) + "." + j.Kind
}

// JobResult is a result a job made, with what a thumbnail needs to show it.
type JobResult struct {
	ID     int64  `json:"id"`
	Kind   string `json:"kind"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

type JobRequestSummary struct {
	Size        *string `json:"size,omitempty"`
	AspectRatio *string `json:"aspectRatio,omitempty"`
	Seconds     *string `json:"seconds,omitempty"`
	Seed        *string `json:"seed,omitempty"`
	Steps       *int64  `json:"steps,omitempty"`
	Count       *int64  `json:"count,omitempty"`
	// NegativePrompt, Loras ("name:strength") and References (media IDs) are as the job asked.
	NegativePrompt *string  `json:"negativePrompt,omitempty"`
	Loras          []string `json:"loras,omitempty"`
	References     []int64  `json:"references,omitempty"`
}

const jobPrefix = "id, account_id, kind, provider, model, "
const jobFields = ", parent_id, status, progress, error, radiance_id, (SELECT json_group_array(json_object('id', id, 'kind', kind, 'width', width, 'height', height) ORDER BY id) FROM media WHERE job_id = jobs.id), created_at, updated_at, staged_set, queue_position, result_set, status IN ('failed','cancelled') AND NOT linked, coalesce(group_id, id), coalesce(request->>'$.fallbackFrom.message',''), origin, origin_detail, origin_ref, action"
const requestSummary = `, coalesce(CASE WHEN json_type(request,'$.prompt')='text' THEN substr(request->>'$.prompt',1,4096) END,''),
	json_object(
		'size', CASE WHEN json_type(request,'$.size')='text' THEN substr(request->>'$.size',1,32) END,
		'aspectRatio', CASE WHEN json_type(request,'$.aspect_ratio')='text' THEN substr(request->>'$.aspect_ratio',1,16) END,
		'seconds', CASE WHEN json_type(request,'$.seconds') IN ('text','integer','real') THEN substr(request->>'$.seconds',1,16) END,
		'seed', CASE WHEN json_type(request,'$.seed')='integer' THEN '' || (request->'$.seed') END,
		'steps', coalesce(CASE WHEN typeof(request->>'$.num_inference_steps')='integer' THEN request->>'$.num_inference_steps' END,
			CASE WHEN typeof(request->>'$.steps')='integer' THEN request->>'$.steps' END),
		'count', CASE WHEN typeof(request->>'$.n')='integer' THEN request->>'$.n' END,
		'negativePrompt', CASE WHEN json_type(request,'$.negative_prompt')='text' THEN substr(request->>'$.negative_prompt',1,4096) END,
		'loras', json((SELECT json_group_array(value) FROM json_each(request,'$.loras') WHERE type='text')),
		'references', json((SELECT json_group_array(value) FROM json_each(request,'$.referenceIds') WHERE type='integer')))`
const jobColumns = jobPrefix + "request" + jobFields + requestSummary
const jobSummaryColumns = jobPrefix + "'null'" + jobFields + requestSummary
const jobStateColumns = jobPrefix + "'null'" + jobFields + ", '', 'null'"

func scanJob(row scanner) (Job, error) {
	var j Job
	var request, results, summary string
	err := row.Scan(&j.ID, &j.AccountID, &j.Kind, &j.Provider, &j.Model, &request, &j.ParentID, &j.Status,
		&j.Progress, &j.Error, &j.RadianceID, &results, &j.CreatedAt, &j.UpdatedAt, &j.StagedSet, &j.QueuePosition, &j.ResultSet, &j.Retryable, &j.GroupID, &j.Fallback, &j.Origin, &j.OriginDetail, &j.OriginRef, &j.Action, &j.Prompt, &summary)
	j.Request = json.RawMessage(request)
	if err == nil {
		err = json.Unmarshal([]byte(results), &j.Results)
	}
	for _, r := range j.Results {
		j.ResultIDs = append(j.ResultIDs, r.ID)
	}
	if err == nil {
		err = json.Unmarshal([]byte(summary), &j.RequestSummary)
	}
	return j, err
}

// CreateJobBatch saves jobs as one group in one transaction. admit, when set, checks each job
// before it is inserted and returns the job to insert, which may take another's place. link,
// when set, joins the saved jobs to their Dream card or comparison and marks them linked, since
// those run them again themselves.
func (s *Store) CreateJobBatch(ctx context.Context, jobs []Job, admit func(context.Context, *sql.Tx, int, Job) (Job, error),
	link func(context.Context, *sql.Tx, []Job) error) ([]Job, error) {
	saved := make([]Job, 0, len(jobs))
	err := s.Write(ctx, func(tx *sql.Tx) error {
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
			if i > 0 && job.GroupID == 0 {
				job.GroupID = saved[0].GroupID
			}
			result, err := insertJob(ctx, tx, job, link != nil)
			if err != nil {
				return err
			}
			saved = append(saved, result)
		}
		if link == nil {
			return nil
		}
		return link(ctx, tx, saved)
	})
	return saved, err
}

func insertJob(ctx context.Context, writer interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, j Job, linked bool) (Job, error) {
	now := j.CreatedAt
	if now == 0 {
		now = time.Now().UnixMilli()
	}
	return scanJob(writer.QueryRowContext(ctx, `
		INSERT INTO jobs (account_id, kind, provider, model, request, parent_id, status, created_at, updated_at, staged_set, result_set, linked, group_id, origin, origin_detail, origin_ref, action)
		SELECT ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, nullif(?, 0), ?, ?, ?, ?
		WHERE ? IS NULL OR EXISTS (SELECT 1 FROM media WHERE id = ? AND account_id = ? AND deleted_at IS NULL)
		RETURNING `+jobColumns, j.AccountID, j.Kind, cmp.Or(j.Provider, ProviderRadiance), j.Model, string(j.Request), j.ParentID, now, now, j.StagedSet, j.ResultSet, linked, j.GroupID, cmp.Or(j.Origin, OriginComposer), j.OriginDetail, j.OriginRef, j.Action,
		j.ParentID, j.ParentID, j.AccountID))
}

func (s *Store) Job(ctx context.Context, account, id int64) (Job, error) {
	return scanJob(s.read.QueryRowContext(ctx, "SELECT "+jobSummaryColumns+" FROM jobs WHERE account_id = ? AND id = ?", account, id))
}

// ListJobs pages an account's unarchived jobs newest first, optionally only those in group (0 for any) or with the given statuses.
func (s *Store) ListJobs(ctx context.Context, account, group, before int64, limit int, statuses ...string) ([]Job, error) {
	wanted, err := json.Marshal(statuses)
	if err != nil {
		return nil, err
	}
	return s.jobs(ctx, jobSummaryColumns, `WHERE account_id = ? AND id < ? AND archived_at IS NULL
		AND (? = 0 OR coalesce(group_id,id) = ?)
		AND (json_array_length(?) = 0 OR status IN (SELECT value FROM json_each(?))) ORDER BY id DESC LIMIT ?`,
		account, before, group, group, string(wanted), string(wanted), limit)
}

func (s *Store) Unfinished(ctx context.Context) ([]Job, error) {
	return s.jobs(ctx, jobColumns, "WHERE status IN ('queued', 'running', 'cancelling') ORDER BY id")
}

func (s *Store) jobs(ctx context.Context, columns, filter string, args ...any) ([]Job, error) {
	rows, err := s.read.QueryContext(ctx, "SELECT "+columns+" FROM jobs "+filter, args...)
	if err != nil {
		return nil, err
	}
	return Collect(rows, func(rows *sql.Rows) (Job, error) { return scanJob(rows) })
}

// ClaimResubmit reports whether a job may be sent again after a restart, marking that it was:
// each job is sent again at most once.
func (s *Store) ClaimResubmit(ctx context.Context, id int64) (bool, error) {
	result, err := s.write.ExecContext(ctx, "UPDATE jobs SET resubmitted = 1 WHERE id = ? AND resubmitted = 0", id)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n == 1, err
}

// StartJob records when the provider took the job, the start of its run time.
func (s *Store) StartJob(ctx context.Context, id int64) error {
	_, err := s.write.ExecContext(ctx, "UPDATE jobs SET started_at = ? WHERE id = ? AND started_at IS NULL", time.Now().UnixMilli(), id)
	return err
}

func (s *Store) UpdateJob(ctx context.Context, j Job) (Job, error) {
	updated, err := scanJob(s.write.QueryRowContext(ctx, `
		UPDATE jobs SET status = ?, progress = ?, error = ?, radiance_id = ?, updated_at = ?
		WHERE id = ? AND account_id = ? RETURNING `+jobStateColumns,
		j.Status, j.Progress, j.Error, j.RadianceID, time.Now().UnixMilli(), j.ID, j.AccountID))
	updated.Request, updated.Prompt, updated.RequestSummary = j.Request, j.Prompt, j.RequestSummary
	return updated, err
}

// RetargetJob moves a running job to another provider, kind, model and request, clearing its remote ID.
func (s *Store) RetargetJob(ctx context.Context, j Job) (Job, error) {
	return scanJob(s.write.QueryRowContext(ctx, `
		UPDATE jobs SET kind = ?, provider = ?, model = ?, request = ?, radiance_id = '', updated_at = ?
		WHERE id = ? AND account_id = ? AND status = 'running' RETURNING `+jobStateColumns,
		j.Kind, cmp.Or(j.Provider, ProviderRadiance), j.Model, string(j.Request), time.Now().UnixMilli(), j.ID, j.AccountID))
}

func (s *Store) CompleteJob(ctx context.Context, j Job, results []Media) (Job, error) {
	var completed Job
	err := s.Write(ctx, func(tx *sql.Tx) error {
		var parent *int64
		var from Origin
		var action, run string
		var group int64
		if err := tx.QueryRowContext(ctx, "SELECT parent_id, origin, origin_ref, origin_detail, action, coalesce(group_id, id), result_set FROM jobs WHERE account_id = ? AND id = ?",
			j.AccountID, j.ID).Scan(&parent, &from.Kind, &from.Ref, &from.Detail, &action, &group, &run); err != nil {
			return err
		}
		// Results keep the prompt as typed, @-mentions and all, not the expanded one Radiance ran.
		var typed struct{ Prompt string }
		_ = json.Unmarshal(j.Request, &typed)
		ids := make([]int64, 0, len(results))
		for i := range results {
			results[i].AccountID = j.AccountID
			results[i].ParentID = parent
			if typed.Prompt != "" {
				results[i].Prompt = typed.Prompt
			}
			if results[i].Origin == "" {
				results[i].Origin, results[i].OriginRef, results[i].OriginDetail = from.Kind, from.Ref, from.Detail
			}
			if results[i].Action == "" {
				results[i].Action = action
			}
			if j.Kind == "upscale" {
				results[i].Hidden = true
			} else if j.StagedSet != "" {
				results[i].SetID, results[i].Hidden = j.StagedSet, true
			} else {
				// A run is what was submitted together, unless the job joins a named one.
				results[i].SetID = cmp.Or(run, strconv.FormatInt(group, 10))
			}
			if err := insertMedia(ctx, tx, &results[i]); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "DELETE FROM media_garbage WHERE path = ?", results[i].Path); err != nil {
				return err
			}
			ids = append(ids, results[i].ID)
		}
		// An upscale's copy replaces the image's earlier one, which goes to the trash. The copy
		// shares its image's place: in Trash if the image was trashed while it ran, and straight
		// to Trash if the image was purged.
		if j.Kind == "upscale" && parent == nil && len(ids) == 1 {
			if _, err := tx.ExecContext(ctx, "UPDATE media SET deleted_at = ? WHERE id = ?", time.Now().UnixMilli(), ids[0]); err != nil {
				return err
			}
		}
		if j.Kind == "upscale" && parent != nil && len(ids) == 1 {
			if _, err := tx.ExecContext(ctx, `UPDATE media SET deleted_at = ? WHERE deleted_at IS NULL AND id =
				(SELECT upscale_id FROM media WHERE account_id = ? AND id = ?)`, time.Now().UnixMilli(), j.AccountID, *parent); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "UPDATE media SET upscale_id = ? WHERE account_id = ? AND id = ?", ids[0], j.AccountID, *parent); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "UPDATE media SET deleted_at = (SELECT deleted_at FROM media WHERE id = ?) WHERE id = ?", *parent, ids[0]); err != nil {
				return err
			}
		}
		data, err := json.Marshal(ids)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE media SET job_id = ? WHERE id IN (SELECT value FROM json_each(?))", j.ID, string(data)); err != nil {
			return err
		}
		completed, err = scanJob(tx.QueryRowContext(ctx, `
			UPDATE jobs SET status = 'done', progress = 100, updated_at = ?
			WHERE id = ? AND account_id = ? AND status = 'running' RETURNING `+jobStateColumns,
			time.Now().UnixMilli(), j.ID, j.AccountID))
		return err
	})
	completed.Prompt, completed.RequestSummary = j.Prompt, j.RequestSummary
	return completed, err
}
