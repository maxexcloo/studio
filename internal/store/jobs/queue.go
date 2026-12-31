package jobs

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

type QueueState struct {
	Paused bool `json:"paused"`
	// Held is an administrator's hold on every account's waiting work.
	Held bool `json:"held"`
	// DreamHeld is an administrator's pause of Dream for every account, apart from each account's own.
	DreamHeld  bool    `json:"dreamHeld"`
	HeldGroups []int64 `json:"heldGroups"`
	// HeldModels are the models whose waiting jobs in a run are held as they refused its first ones.
	HeldModels []HeldModel `json:"heldModels"`
	Queued     int         `json:"queued"`
	Running    int         `json:"running"`
	Failed     int         `json:"failed"`
	// Done counts the finished jobs of each group that still has work waiting or running.
	Done map[int64]int `json:"done"`
}

// HeldModel is a run's model held after its first jobs failed alike, with their error.
type HeldModel struct {
	Group int64  `json:"group"`
	Model string `json:"model"`
	Error string `json:"error"`
}

// DreamHeldSQL is whether an administrator paused Dream for every account.
const DreamHeldSQL = `EXISTS (SELECT 1 FROM studio_settings WHERE key='` + settings.DreamHoldKey + `')`

// HeldJobSQL matches a queued job held by an account pause, group pause, held model, queue hold,
// paused Radiance service or, for Dream's own work, Dream's pause for everyone. A liked draft's
// upgrade is the person's, so that last leaves it going, as their own pause of Dream does.
const HeldJobSQL = `(EXISTS (SELECT 1 FROM queue_hold)
	OR jobs.origin='dream' AND NOT ` + provenance.UpgradeJobSQL + ` AND ` + DreamHeldSQL + `
	OR coalesce((SELECT paused FROM queue_controls WHERE account_id=jobs.account_id),0)
	OR EXISTS (SELECT 1 FROM queue_group_holds h WHERE h.account_id=jobs.account_id AND h.group_id=coalesce(jobs.group_id,jobs.id))
	OR EXISTS (SELECT 1 FROM queue_model_holds h WHERE h.account_id=jobs.account_id AND h.group_id=coalesce(jobs.group_id,jobs.id) AND h.model=jobs.model)
	OR jobs.provider='radiance' AND EXISTS (SELECT 1 FROM service_holds WHERE kind=jobs.kind))`

const heldJob = HeldJobSQL

func (s *Store) QueueState(ctx context.Context, account int64) (QueueState, error) {
	var state QueueState
	var groups, models, done string
	err := s.db.ReadDB.QueryRowContext(ctx, `SELECT coalesce((SELECT paused FROM queue_controls WHERE account_id=?1),0),
	  EXISTS (SELECT 1 FROM queue_hold),`+DreamHeldSQL+`,
	  (SELECT json_group_array(group_id) FROM (SELECT group_id FROM queue_group_holds WHERE account_id=?1 ORDER BY group_id)),
	  (SELECT json_group_array(json_object('group',h.group_id,'model',h.model,'error',h.error)) FROM queue_model_holds h WHERE h.account_id=?1
	    AND EXISTS (SELECT 1 FROM jobs j WHERE j.account_id=?1 AND coalesce(j.group_id,j.id)=h.group_id AND j.model=h.model AND j.status='queued')),
	  (SELECT json_group_object(CAST(g AS TEXT), n) FROM (SELECT g, (SELECT count(*) FROM jobs
	    WHERE account_id=?1 AND coalesce(group_id,id)=g AND status='done') n FROM (SELECT DISTINCT coalesce(group_id,id) g
	    FROM jobs WHERE account_id=?1 AND status IN ('queued','running','cancelling'))) WHERE n>0),
	  coalesce(sum(status='queued'),0),coalesce(sum(status IN ('running','cancelling')),0),coalesce(sum(status='failed'),0)
	  FROM jobs WHERE account_id=?1 AND archived_at IS NULL AND status IN ('queued','running','cancelling','failed') AND NOT `+provenance.UpgradeJobSQL, account).
		Scan(&state.Paused, &state.Held, &state.DreamHeld, &groups, &models, &done, &state.Queued, &state.Running, &state.Failed)
	if err == nil {
		err = errors.Join(json.Unmarshal([]byte(groups), &state.HeldGroups), json.Unmarshal([]byte(models), &state.HeldModels),
			json.Unmarshal([]byte(done), &state.Done))
	}
	return state, err
}

// JobHeld reports whether a waiting job must stay queued rather than reach its provider.
func (s *Store) JobHeld(ctx context.Context, job Job) (bool, error) {
	var held bool
	err := s.db.ReadDB.QueryRowContext(ctx, `SELECT `+heldJob+` FROM jobs WHERE id=?`, job.ID).Scan(&held)
	return held, err
}

// OwnWorkWaits reports whether anyone's own Radiance image or video work waits unheld, which
// Dream's waits behind. Work for the models in paused, a JSON array, can't start, so it holds
// nothing back.
func (s *Store) OwnWorkWaits(ctx context.Context, paused string) (bool, error) {
	var waits bool
	err := s.db.ReadDB.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM jobs WHERE status='queued' AND origin<>'dream'
		AND provider='radiance' AND kind IN ('image','video') AND model NOT IN (SELECT value FROM json_each(?1))
		AND NOT `+heldJob+`)`, paused).Scan(&waits)
	return waits, err
}

// DreamWaits reports whether Dream's own Radiance image or video work waits unheld, for a model not in paused, a
// JSON array.
func (s *Store) DreamWaits(ctx context.Context, paused string) (bool, error) {
	var waits bool
	err := s.db.ReadDB.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM jobs WHERE status='queued' AND origin='dream'
		AND provider='radiance' AND kind IN ('image','video') AND model NOT IN (SELECT value FROM json_each(?1))
		AND NOT `+heldJob+`)`, paused).Scan(&waits)
	return waits, err
}

// OwnWorkChanged is when anyone's own work last changed, in Unix milliseconds; 0 with none.
func (s *Store) OwnWorkChanged(ctx context.Context) (int64, error) {
	var at int64
	err := s.db.ReadDB.QueryRowContext(ctx, "SELECT coalesce(max(updated_at),0) FROM jobs WHERE origin<>'dream'").Scan(&at)
	return at, err
}

// ImagesWait reports whether a Radiance image waits unheld that a waiting video starts after:
// anyone's own, and Dream's too for Dream's video, but none of its account's placed after it. One for a model in paused, a JSON array, can't
// start, so no video waits for it.
func (s *Store) ImagesWait(ctx context.Context, video Job, paused string) (bool, error) {
	var waits bool
	err := s.db.ReadDB.QueryRowContext(ctx, `WITH v AS (SELECT `+lineColumns+` FROM jobs WHERE id=?2)
		SELECT EXISTS (SELECT 1 FROM v WHERE `+imageFirst+`)`, paused, video.ID).Scan(&waits)
	return waits, err
}

// lineColumns are what imageFirst reads of a waiting video v.
const lineColumns = `id,account_id,kind,origin,origin_ref,lane,queue_position`

// imageFirst is whether an image waits that the waiting video v starts after (ImagesWait); ?1 is the
// paused models.
var imageFirst = `EXISTS (SELECT 1 FROM jobs WHERE jobs.status='queued' AND (v.origin='dream' OR jobs.origin<>'dream')
	AND jobs.provider='radiance' AND jobs.kind='image' AND jobs.model NOT IN (SELECT value FROM json_each(?1))
	AND (jobs.account_id<>v.account_id OR (` + jobLine + `) < (` + laneOf("v") + `,` + placeOf("v") + `,v.id))
	AND NOT ` + heldJob + `)`

// VideosFree lists those of the waiting videos ids that start after no waiting image (ImagesWait).
func (s *Store) VideosFree(ctx context.Context, ids []int64, paused string) ([]int64, error) {
	wanted, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	rows, err := s.db.ReadDB.QueryContext(ctx, `WITH v AS (SELECT `+lineColumns+` FROM jobs WHERE id IN (SELECT value FROM json_each(?2)))
		SELECT id FROM v WHERE NOT `+imageFirst, paused, string(wanted))
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (int64, error) {
		var id int64
		err := rows.Scan(&id)
		return id, err
	})
}

// ModelWaits reports whether a Radiance job for model waits unheld that could start before other
// models' work, so no video that starts after a waiting image (ImagesWait): anyone's own only when
// ownOnly.
func (s *Store) ModelWaits(ctx context.Context, model string, ownOnly bool, paused string) (bool, error) {
	var waits bool
	err := s.db.ReadDB.QueryRowContext(ctx, `WITH v AS (SELECT `+lineColumns+` FROM jobs WHERE status='queued' AND model=?2
			AND (NOT ?3 OR origin<>'dream') AND provider='radiance' AND NOT `+heldJob+`)
		SELECT EXISTS (SELECT 1 FROM v WHERE kind<>'video' OR NOT `+imageFirst+`)`, paused, model, ownOnly).Scan(&waits)
	return waits, err
}

// WaitingModel is a model an account's Radiance image or video work waits for, its own or Dream's.
type WaitingModel struct {
	Account int64
	Model   string
	Own     bool
}

// WaitingModels lists the models each account's unheld work waits for but those in paused, a JSON
// array, which can't start.
func (s *Store) WaitingModels(ctx context.Context, paused string) ([]WaitingModel, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, `SELECT DISTINCT account_id, model, origin<>'dream' FROM jobs WHERE status='queued'
		AND provider='radiance' AND kind IN ('image','video') AND model NOT IN (SELECT value FROM json_each(?1)) AND NOT `+heldJob, paused)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (WaitingModel, error) {
		var w WaitingModel
		err := rows.Scan(&w.Account, &w.Model, &w.Own)
		return w, err
	})
}

func (s *Store) SetQueuePaused(ctx context.Context, account int64, paused bool) error {
	_, err := s.db.WriteDB.ExecContext(ctx, `INSERT INTO queue_controls VALUES (?,?) ON CONFLICT(account_id) DO UPDATE SET paused=excluded.paused`, account, paused)
	return err
}

// A run of manyJobs or more holds a model's waiting jobs once its first alikeFailures failed alike.
const (
	manyJobs      = 10
	alikeFailures = 2
)

// HoldGroupModel holds the waiting jobs of a failed job's model in its run when the run is large and
// that model has made nothing in it but the same error, reporting whether it did.
func (s *Store) HoldGroupModel(ctx context.Context, job Job) (bool, error) {
	result, err := s.db.WriteDB.ExecContext(ctx, `WITH run AS MATERIALIZED (SELECT model,status,error,retry_of,archived_at FROM jobs
			WHERE account_id=?1 AND coalesce(group_id,id)=?2)
		INSERT OR IGNORE INTO queue_model_holds SELECT ?1,?2,?3,?4
		WHERE (SELECT count(*) FROM run WHERE retry_of IS NULL) >= ?5
			AND (SELECT count(*) FROM run WHERE model=?3 AND status='failed' AND error=?4 AND archived_at IS NULL) >= ?6
			AND NOT EXISTS (SELECT 1 FROM run WHERE model=?3 AND status='done')
			AND EXISTS (SELECT 1 FROM run WHERE model=?3 AND status='queued')`, job.AccountID, job.GroupID, job.Model, job.Error, manyJobs, alikeFailures)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n == 1, err
}

// ReleaseGroupModels lets go of the waiting jobs of a run's held models, or of only model.
func (s *Store) ReleaseGroupModels(ctx context.Context, account, group int64, model string) error {
	_, err := s.db.WriteDB.ExecContext(ctx, `DELETE FROM queue_model_holds WHERE account_id=?1 AND group_id=?2 AND (?3='' OR model=?3)`, account, group, model)
	return err
}

// SetGroupPaused holds or releases one of the account's job groups, failing when the group has no
// jobs. Releasing it releases its held models too.
func (s *Store) SetGroupPaused(ctx context.Context, account, group int64, paused bool) error {
	return s.db.Write(ctx, func(tx *sql.Tx) error {
		var exists bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM jobs WHERE account_id=? AND coalesce(group_id,id)=?)`,
			account, group).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return sql.ErrNoRows
		}
		query := `DELETE FROM queue_group_holds WHERE account_id=? AND group_id=?`
		if paused {
			query = `INSERT OR IGNORE INTO queue_group_holds VALUES (?,?)`
		}
		_, err := tx.ExecContext(ctx, query, account, group)
		if err == nil && !paused {
			_, err = tx.ExecContext(ctx, `DELETE FROM queue_model_holds WHERE account_id=? AND group_id=?`, account, group)
		}
		return err
	})
}

// SetQueueHold sets the administrator's hold on every account's waiting work.
func (s *Store) SetQueueHold(ctx context.Context, held bool) error {
	query := `DELETE FROM queue_hold`
	if held {
		query = `INSERT OR IGNORE INTO queue_hold VALUES (1)`
	}
	_, err := s.db.WriteDB.ExecContext(ctx, query)
	return err
}

// ServiceHolds lists the job kinds whose Radiance service an administrator paused.
func (s *Store) ServiceHolds(ctx context.Context) ([]string, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, `SELECT kind FROM service_holds ORDER BY kind`)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (string, error) {
		var kind string
		err := rows.Scan(&kind)
		return kind, err
	})
}

// SetServiceHold pauses or resumes the Radiance service that runs kind's jobs.
func (s *Store) SetServiceHold(ctx context.Context, kind string, held bool) error {
	query := `DELETE FROM service_holds WHERE kind=?`
	if held {
		query = `INSERT OR IGNORE INTO service_holds VALUES (?)`
	}
	_, err := s.db.WriteDB.ExecContext(ctx, query, kind)
	return err
}

// WaitingAccounts lists accounts with queued jobs.
func (s *Store) WaitingAccounts(ctx context.Context) ([]int64, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, `SELECT DISTINCT account_id FROM jobs WHERE status='queued' ORDER BY account_id`)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (int64, error) {
		var id int64
		err := rows.Scan(&id)
		return id, err
	})
}

// dispatchOrder starts the account's work in its line (jobLine).
var dispatchOrder = ` ORDER BY ` + jobLine

// Waiting lists the account's queued jobs in dispatch order.
func (s *Store) Waiting(ctx context.Context, account int64) ([]Job, error) {
	jobs, err := s.unlined(ctx, jobsColumns, `WHERE account_id=? AND status='queued'`+dispatchOrder, account)
	// The whole line in order gives each job its place.
	for i := range jobs {
		jobs[i].Line = i + 1
	}
	return jobs, err
}

// ReleasableAll lists every account's queued jobs that no pause or hold keeps waiting: in dispatch
// order, the accounts taking turns within each step of it, the account served least recently
// first. Positions are per account, so one account's backlog never holds back another's.
func (s *Store) ReleasableAll(ctx context.Context) ([]Job, error) {
	return s.unlined(ctx, jobsColumns, `WHERE status='queued' AND NOT `+heldJob+` ORDER BY `+laneOf("jobs")+`,
		row_number() OVER (PARTITION BY account_id, `+laneOf("jobs")+` ORDER BY `+jobLine+`),
		(SELECT max(started_at) FROM jobs served WHERE served.account_id=jobs.account_id AND served.started_at IS NOT NULL) NULLS FIRST, `+jobLine)
}

// Releasable lists the account's queued jobs that no pause or hold keeps waiting, in dispatch order.
func (s *Store) Releasable(ctx context.Context, account int64) ([]Job, error) {
	return s.unlined(ctx, jobsColumns, `WHERE account_id=? AND status='queued' AND NOT `+heldJob+dispatchOrder, account)
}

// HeldWaiting lists the queued jobs a pause or hold keeps waiting that still show why they waited
// before it: the account's, or every account's when account is 0.
func (s *Store) HeldWaiting(ctx context.Context, account int64) ([]Job, error) {
	return s.unlined(ctx, jobsColumns, `WHERE status='queued' AND waiting<>'' AND (?1=0 OR account_id=?1) AND `+heldJob, account)
}

// SetWaiting records why queued jobs that haven't been sent wait, returning those it changed.
func (s *Store) SetWaiting(ctx context.Context, ids []int64, why string) ([]Job, error) {
	wanted, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	rows, err := s.db.WriteDB.QueryContext(ctx, `UPDATE jobs SET waiting=?1,updated_at=?2 WHERE id IN (SELECT value FROM json_each(?3))
		AND status='queued' AND radiance_id='' AND waiting<>?1 RETURNING `+unlinedColumns,
		why, time.Now().UnixMilli(), string(wanted))
	if err != nil {
		return nil, err
	}
	jobs, err := database.Collect(rows, func(rows *sql.Rows) (Job, error) { return scanJob(rows) })
	if err != nil || len(jobs) == 0 {
		return nil, err
	}
	return jobs, lineUp(ctx, s.db.ReadDB, jobs)
}

// GroupJobs lists one group's jobs with the given statuses, oldest first.
func (s *Store) GroupJobs(ctx context.Context, account, group int64, statuses ...string) ([]Job, error) {
	wanted, err := json.Marshal(statuses)
	if err != nil {
		return nil, err
	}
	return s.jobs(ctx, jobsColumns, `WHERE account_id=? AND coalesce(group_id,id)=? AND archived_at IS NULL
		AND status IN (SELECT value FROM json_each(?)) ORDER BY `+jobLine, account, group, string(wanted))
}

// FailedJobs lists the account's unarchived failed jobs, oldest first.
func (s *Store) FailedJobs(ctx context.Context, account int64) ([]Job, error) {
	return s.jobs(ctx, jobsColumns, `WHERE account_id=? AND status='failed' AND archived_at IS NULL AND NOT `+provenance.UpgradeJobSQL+` ORDER BY id`, account)
}

// MoveWaiting moves the account's waiting jobs ids, keeping their order, to position among its other
// waiting jobs, counting from 0, ahead of whatever their origin and kind would put first: each
// takes the lane of the job it now follows, or of the one it now leads where the first is not of its kind. A person's own work
// stays ahead of Dream's. Every waiting job keeps its new place against work sent later.
func (s *Store) MoveWaiting(ctx context.Context, account int64, ids []int64, position int) ([]Job, error) {
	var moved []Job
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		type waiting struct {
			id    int64
			lane  int
			dream bool
		}
		rows, err := tx.QueryContext(ctx, `SELECT id, `+laneOf("jobs")+`, origin='dream' FROM jobs
			WHERE account_id=? AND status='queued' ORDER BY `+jobLine, account)
		if err != nil {
			return err
		}
		line, err := database.Collect(rows, func(rows *sql.Rows) (waiting, error) {
			var w waiting
			err := rows.Scan(&w.id, &w.lane, &w.dream)
			return w, err
		})
		if err != nil {
			return err
		}
		var block, rest []waiting
		for _, w := range line {
			if slices.Contains(ids, w.id) {
				block = append(block, w)
			} else {
				rest = append(rest, w)
			}
		}
		if len(block) == 0 || len(block) != len(slices.Compact(slices.Sorted(slices.Values(ids)))) {
			return sql.ErrNoRows
		}
		position = min(max(position, 0), len(rest))
		lane := -1
		for _, w := range rest[max(position-1, 0):min(position+1, len(rest))] {
			if lane < 0 && w.dream == block[0].dream {
				lane = w.lane
			}
		}
		if lane < 0 && len(rest) > 0 || slices.ContainsFunc(block, func(w waiting) bool { return w.dream != block[0].dream }) {
			return accounts.ErrForbidden
		}
		order := slices.Concat(rest[:position], block, rest[position:])
		now := time.Now().UnixMilli()
		for i, w := range order {
			query, args := `UPDATE jobs SET queue_position=? WHERE id=?`, []any{(i + 1) * 1024, w.id}
			if slices.Contains(block, w) && lane >= 0 {
				query, args = `UPDATE jobs SET queue_position=?, lane=?, updated_at=? WHERE id=?`, []any{(i + 1) * 1024, lane, now, w.id}
			}
			if _, err := tx.ExecContext(ctx, query, args...); err != nil {
				return err
			}
		}
		rows, err = tx.QueryContext(ctx, `SELECT `+jobsSummaryColumns+` FROM jobs`+jobSets+`WHERE account_id=? AND status='queued' ORDER BY `+jobLine, account)
		if err != nil {
			return err
		}
		moved, err = database.Collect(rows, func(rows *sql.Rows) (Job, error) { return scanJob(rows) })
		// The whole line in order gives each job its place.
		for i := range moved {
			moved[i].Line = i + 1
		}
		return err
	})
	return moved, err
}

// GroupWaiting counts the images each listed group's waiting jobs ask for.
func (s *Store) GroupWaiting(ctx context.Context, account int64, groups []int64) (map[int64]int, error) {
	counts := make(map[int64]int, len(groups))
	wanted, err := json.Marshal(groups)
	if err != nil {
		return nil, err
	}
	rows, err := s.db.ReadDB.QueryContext(ctx, `SELECT coalesce(group_id,id), sum(max(coalesce(count,1),1)) FROM jobs
		WHERE account_id=? AND coalesce(group_id,id) IN (SELECT value FROM json_each(?)) AND kind='image' AND status='queued'
		GROUP BY coalesce(group_id,id)`, account, string(wanted))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var group int64
		var count int
		if err := rows.Scan(&group, &count); err != nil {
			return nil, err
		}
		counts[group] = count
	}
	return counts, rows.Err()
}

// SetGroupSpeed sets the Speed of one group's jobs that wait unsent, returning them.
func (s *Store) SetGroupSpeed(ctx context.Context, account, group int64, speed string) ([]Job, error) {
	var jobs []Job
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `UPDATE jobs SET speed=?,updated_at=? WHERE account_id=? AND coalesce(group_id,id)=?
			AND status='queued' AND radiance_id='' AND archived_at IS NULL RETURNING `+unlinedColumns, speed, time.Now().UnixMilli(), account, group)
		if err != nil {
			return err
		}
		if jobs, err = database.Collect(rows, func(rows *sql.Rows) (Job, error) { return scanJob(rows) }); err != nil {
			return err
		}
		return lineUp(ctx, tx, jobs)
	})
	return jobs, err
}

// JobRequest reads an unarchived job with its request.
func (s *Store) JobRequest(ctx context.Context, account, id int64) (Job, error) {
	return scanJob(s.db.ReadDB.QueryRowContext(ctx, `SELECT `+jobColumns+` FROM jobs WHERE account_id=? AND id=? AND archived_at IS NULL`, account, id))
}

// ClaimRetry archives a failed or cancelled job for its retry, reporting false when another retry
// already claimed it.
func (s *Store) ClaimRetry(ctx context.Context, account, id int64) (bool, error) {
	result, err := s.db.WriteDB.ExecContext(ctx, `UPDATE jobs SET archived_at=? WHERE id=? AND account_id=? AND archived_at IS NULL
		AND status IN ('failed','cancelled')`, time.Now().UnixMilli(), id, account)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n == 1, err
}

// SetAside takes a job out of the queue's lists, as the one now tried in its place does it instead.
func SetAside(ctx context.Context, tx *sql.Tx, id int64) error {
	_, err := tx.ExecContext(ctx, "UPDATE jobs SET archived_at=? WHERE id=? AND archived_at IS NULL", time.Now().UnixMilli(), id)
	return err
}

// Join marks a job as asked for by what origin and ref name, whose results go in the set.
func Join(ctx context.Context, tx *sql.Tx, id int64, origin, ref string, set int64) error {
	_, err := tx.ExecContext(ctx, "UPDATE jobs SET origin=?,origin_ref=?,set_id=? WHERE id=?", origin, ref, set, id)
	return err
}

// Retitle gives the jobs that origin and ref asked for its new title.
func Retitle(ctx context.Context, tx *sql.Tx, account int64, origin, ref, title string) error {
	_, err := tx.ExecContext(ctx, "UPDATE jobs SET origin_detail=? WHERE account_id=? AND origin=? AND origin_ref=?", title, account, origin, ref)
	return err
}

// Unarchive returns a claimed job to the failed list when its retry could not be admitted.
func (s *Store) Unarchive(ctx context.Context, account, id int64) error {
	_, err := s.db.WriteDB.ExecContext(ctx, `UPDATE jobs SET archived_at=NULL WHERE id=? AND account_id=?`, id, account)
	return err
}

// CancelWaiting cancels those of the account's jobs ids that still wait unsent, in one write, and
// returns them. Callers make sure none has a run.
func (s *Store) CancelWaiting(ctx context.Context, account int64, ids []int64) ([]Job, error) {
	wanted, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	rows, err := s.db.WriteDB.QueryContext(ctx, `UPDATE jobs SET status='cancelled',waiting='',updated_at=? WHERE account_id=?
		AND status='queued' AND id IN (SELECT value FROM json_each(?)) RETURNING `+unlinedColumns, time.Now().UnixMilli(), account, string(wanted))
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (Job, error) { return scanJob(rows) })
}

// ClearGroupHold drops a group's pause and held models once none of its jobs waits or runs, so a later retry into
// the group doesn't inherit it.
func (s *Store) ClearGroupHold(ctx context.Context, account, group int64) error {
	for _, table := range []string{"queue_group_holds", "queue_model_holds"} {
		if _, err := s.db.WriteDB.ExecContext(ctx, `DELETE FROM `+table+` WHERE account_id=?1 AND group_id=?2 AND NOT EXISTS (
			SELECT 1 FROM jobs WHERE account_id=?1 AND coalesce(group_id,id)=?2 AND status IN ('queued','running','cancelling'))`, account, group); err != nil {
			return err
		}
	}
	return nil
}

// ArchiveFailed archives the account's failed jobs, or one group's when group is positive.
func (s *Store) ArchiveFailed(ctx context.Context, account, group int64) (int64, error) {
	result, err := s.db.WriteDB.ExecContext(ctx, `UPDATE jobs SET archived_at=? WHERE account_id=? AND status='failed' AND archived_at IS NULL
		AND (?=0 OR coalesce(group_id,id)=?)`, time.Now().UnixMilli(), account, group, group)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}

// KindLoad is how many of an account's jobs of one kind wait or run.
type KindLoad struct {
	Queued  int `json:"queued"`
	Running int `json:"running"`
}

// QueueLoad counts the account's unfinished jobs by route, the kind prefixed by any provider but Radiance.
func (s *Store) QueueLoad(ctx context.Context, account int64) (map[string]KindLoad, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, `SELECT CASE provider WHEN 'radiance' THEN kind ELSE provider || '.' || kind END, sum(status='queued'), sum(status IN ('running','cancelling'))
		FROM jobs WHERE account_id=? AND status IN ('queued','running','cancelling') AND NOT `+provenance.UpgradeJobSQL+` GROUP BY 1`, account)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	load := map[string]KindLoad{}
	for rows.Next() {
		var kind string
		var l KindLoad
		if err := rows.Scan(&kind, &l.Queued, &l.Running); err != nil {
			return nil, err
		}
		load[kind] = l
	}
	return load, rows.Err()
}

// QueueIdle reports whether no job is running or waiting to run unheld, so background work leaves the GPU to people.
func (s *Store) QueueIdle(ctx context.Context) (bool, error) {
	var busy bool
	err := s.db.ReadDB.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM jobs WHERE status IN ('running', 'cancelling')
		OR (status = 'queued' AND NOT `+heldJob+`))`).Scan(&busy)
	return !busy, err
}

// Away reports whether nothing but Dream is running or queued, so nobody waits on Studio.
func (s *Store) Away(ctx context.Context) (bool, error) {
	var busy bool
	err := s.db.ReadDB.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM jobs WHERE origin != 'dream' AND (status IN ('running', 'cancelling')
		OR (status = 'queued' AND NOT `+heldJob+`)))`).Scan(&busy)
	return !busy, err
}
