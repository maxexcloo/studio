package jobs

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"

	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// jobSet reads a job's set and whether it is staged. A run is what was submitted together,
// unless the job joins a set of its own, so a job without one makes its group's.
func jobSet(ctx context.Context, tx *sql.Tx, account, job int64) (int64, bool, error) {
	var set *int64
	var staged bool
	var group int64
	var origin string
	if err := tx.QueryRowContext(ctx, `SELECT set_id, coalesce((SELECT staged FROM sets WHERE id = jobs.set_id), 0), coalesce(group_id, id), iif(`+provenance.UpgradeJobSQL+`, 'composer', origin)
		FROM jobs WHERE account_id = ? AND id = ?`, account, job).Scan(&set, &staged, &group, &origin); err != nil {
		return 0, false, err
	}
	if set != nil {
		return *set, staged, nil
	}
	created, err := items.NewSet(ctx, tx, account, origin, false)
	if err == nil {
		_, err = tx.ExecContext(ctx, "UPDATE jobs SET set_id = ? WHERE account_id = ? AND coalesce(group_id, id) = ? AND set_id IS NULL", created, account, group)
	}
	return created, false, err
}

// retrying keeps the failed jobs whose automatic retry is waiting.
const retrying = "WHERE status = 'failed' AND retry_at > 0 AND archived_at IS NULL"

// UpdateJob records a job's state; the request it returns is the one it was given.
func (s *Store) UpdateJob(ctx context.Context, j Job) (Job, error) {
	if j.Status != "queued" && j.Status != "running" {
		j.Waiting = ""
	}
	updated, err := scanJob(s.db.WriteDB.QueryRowContext(ctx, `
		UPDATE jobs SET status = ?, progress = ?, error = ?, error_code = ?, error_detail = ?, radiance_id = ?, temporary = ?, waiting = ?, updated_at = ?
		WHERE id = ? AND account_id = ? RETURNING `+jobSummaryColumns,
		j.Status, j.Progress, j.Error, j.ErrorCode, j.ErrorDetail, j.RadianceID, j.Temporary, j.Waiting, time.Now().UnixMilli(), j.ID, j.AccountID))
	updated.Request, updated.LoRATriggers, updated.UpscaleAfter, updated.Enhance, updated.EnhanceAddOns, updated.SideBySide, updated.History, updated.SetAside =
		j.Request, j.LoRATriggers, j.UpscaleAfter, j.Enhance, j.EnhanceAddOns, j.SideBySide, j.History, j.SetAside
	return updated, err
}

// SetRetry records a job's automatic retries: when it runs again, if it waits to, and how many its
// lineage has had.
func (s *Store) SetRetry(ctx context.Context, id, at int64, attempts int) error {
	_, err := s.db.WriteDB.ExecContext(ctx, "UPDATE jobs SET retry_at = ?, retry_attempts = ? WHERE id = ?", at, attempts, id)
	return err
}

// RetryingJobs are the failed jobs whose automatic retry is waiting.
func (s *Store) RetryingJobs(ctx context.Context) ([]Job, error) {
	return s.jobs(ctx, jobsSummaryColumns, retrying)
}

func (s *Store) CompleteJob(ctx context.Context, j Job, results []items.Media) (Job, error) {
	var completed Job
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		var parent *int64
		var from provenance.Origin
		var action, typed, negative, named, characters string
		// Results keep the prompt and negative prompt as asked, not the expanded ones Radiance ran.
		if err := tx.QueryRowContext(ctx, "SELECT parent_id, origin, origin_ref, origin_detail, action, prompt, negative_prompt, result_title, characters FROM jobs WHERE account_id = ? AND id = ?",
			j.AccountID, j.ID).Scan(&parent, &from.Kind, &from.Ref, &from.Detail, &action, &typed, &negative, &named, &characters); err != nil {
			return err
		}
		var shown []int64
		if err := json.Unmarshal([]byte(characters), &shown); err != nil {
			return err
		}
		if from == provenance.UpgradeOrigin {
			from = provenance.Origin{Kind: provenance.OriginComposer}
		}
		var set int64
		var staged bool
		var title string
		if j.Kind != "upscale" && len(results) > 0 {
			var err error
			if set, staged, err = jobSet(ctx, tx, j.AccountID, j.ID); err != nil {
				return err
			}
			if err = tx.QueryRowContext(ctx, "SELECT title FROM sets WHERE id = ?", set).Scan(&title); err != nil {
				return err
			}
		}
		ids := make([]int64, 0, len(results))
		for i := range results {
			results[i].AccountID, results[i].JobID = j.AccountID, &j.ID
			results[i].ParentID, results[i].Characters = parent, shown
			if typed != "" {
				if results[i].Prompt != typed {
					results[i].Settings.Sent = results[i].Prompt
				}
				results[i].Prompt = typed
				if sent := results[i].Settings.Negative; sent != "" && sent != negative {
					results[i].Settings.Negative, results[i].Settings.SentNegative = negative, sent
				}
			}
			if results[i].Origin == "" {
				results[i].Origin, results[i].OriginRef, results[i].OriginDetail = from.Kind, from.Ref, from.Detail
			}
			if results[i].Action == "" {
				results[i].Action = action
			}
			if results[i].Title == "" {
				results[i].Title = named
			}
			if j.Kind == "upscale" {
				results[i].Hidden = true
			} else {
				results[i].SetID, results[i].SetTitle, results[i].Hidden = &set, title, staged
			}
			if err := items.Insert(ctx, tx, &results[i]); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "DELETE FROM media_garbage WHERE path = ?", results[i].Path); err != nil {
				return err
			}
			ids = append(ids, results[i].ID)
		}
		// An upscale's copy joins the image's earlier ones as its latest; the copy of an image deleted
		// or retired while it ran is deleted too.
		if j.Kind == "upscale" && len(ids) == 1 {
			drop := parent == nil
			if !drop {
				res, err := tx.ExecContext(ctx, "UPDATE media SET upscale_id = ? WHERE account_id = ? AND id = ? AND deleted_at IS NULL", ids[0], j.AccountID, *parent)
				if err != nil {
					return err
				}
				n, err := res.RowsAffected()
				if err != nil {
					return err
				}
				drop = n == 0
			}
			if drop {
				if _, err := items.Delete(ctx, tx, "id = ?", ids[0]); err != nil {
					return err
				}
				ids = nil
			}
		}
		data, err := json.Marshal(ids)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE media SET (job_id, draft, prompt_history) = (SELECT id, draft, iif(kind = 'upscale', '[]', prompt_history) FROM jobs WHERE id = ?) WHERE id IN (SELECT value FROM json_each(?))", j.ID, string(data)); err != nil {
			return err
		}
		completed, err = scanJob(tx.QueryRowContext(ctx, `
			UPDATE jobs SET status = 'done', progress = 100, waiting = '', updated_at = ?
			WHERE id = ? AND account_id = ? AND status = 'running' RETURNING `+jobSummaryColumns,
			time.Now().UnixMilli(), j.ID, j.AccountID))
		return err
	})
	completed.Request, completed.LoRATriggers, completed.UpscaleAfter, completed.Enhance, completed.EnhanceAddOns, completed.SetAside = j.Request, j.LoRATriggers, j.UpscaleAfter, j.Enhance, j.EnhanceAddOns, j.SetAside
	return completed, err
}
