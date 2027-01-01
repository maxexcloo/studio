package jobs

import (
	"context"
	"database/sql"
	"encoding/json"
	"maps"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/store/database"
)

// Tier is where a job's origin puts it in line: the composer's and other direct runs first, then
// Iterate's (the composer's with a trail), then Chat's and MCP's, then Dream's. laneOf holds the same
// order in SQL.
func (j Job) Tier() int {
	switch {
	case j.Origin == "composer" && j.OriginRef != "":
		return 1
	case j.Origin == "chat", j.Origin == "mcp":
		return 2
	case j.Origin == "dream":
		return 3
	}
	return 0
}

// Jumps reports whether a new job starts before a waiting one however long that has waited: a
// person's before Dream's, then an image before a video, then an earlier tier, unless a person
// moved the waiting one. laneOf is the same order in SQL.
func (j Job) Jumps(waiting Job) bool {
	if waiting.Moved {
		return false
	}
	if j.Background() != waiting.Background() {
		return waiting.Background()
	}
	if video := j.Kind == "video"; video != (waiting.Kind == "video") {
		return !video
	}
	return j.Tier() < waiting.Tier()
}

// laneOf is the lane a waiting job of table t starts in: the one a person moved it into, else a
// person's before Dream's, images before videos, then by tier. placeOf is its place within it: where
// a person moved it or groupJob put it, else after every earlier job.
func laneOf(t string) string {
	return strings.ReplaceAll(`coalesce(t.lane, (t.origin='dream')*8 + (t.kind='video')*4 +
		CASE WHEN t.origin='composer' AND t.origin_ref<>'' THEN 1 WHEN t.origin IN ('chat','mcp') THEN 2 WHEN t.origin='dream' THEN 3 ELSE 0 END)`, "t.", t+".")
}

func placeOf(t string) string {
	return strings.ReplaceAll(`CASE WHEN t.queue_position=0 THEN t.id*1024 ELSE t.queue_position END`, "t.", t+".")
}

// jobLine orders waiting jobs as they start.
var jobLine = laneOf("jobs") + "," + placeOf("jobs") + ",jobs.id"

// jobLineAt is a waiting job's place in its account's line, counting from 1; 0 for any other job.
var jobLineAt = `CASE WHEN jobs.status='queued' THEN 1 + (SELECT count(*) FROM jobs w WHERE w.account_id=jobs.account_id
	AND w.status='queued' AND (` + laneOf("w") + `,` + placeOf("w") + `,w.id) < (` + jobLine + `)) ELSE 0 END`

// lineUp numbers the places in line of the jobs that wait, reading each account's line once: jobLineAt
// counts it again for every job.
func lineUp(ctx context.Context, db database.Querier, jobs []Job) error {
	accounts := map[int64]bool{}
	for _, job := range jobs {
		if job.Status == "queued" {
			accounts[job.AccountID] = true
		}
	}
	if len(accounts) == 0 {
		return nil
	}
	wanted, err := json.Marshal(slices.Collect(maps.Keys(accounts)))
	if err != nil {
		return err
	}
	rows, err := db.QueryContext(ctx, `SELECT id, row_number() OVER (PARTITION BY account_id ORDER BY `+jobLine+`) FROM jobs
		WHERE status='queued' AND account_id IN (SELECT value FROM json_each(?))`, string(wanted))
	if err != nil {
		return err
	}
	defer rows.Close()
	lines := map[int64]int{}
	for rows.Next() {
		var id int64
		var line int
		if err := rows.Scan(&id, &line); err != nil {
			return err
		}
		lines[id] = line
	}
	for i := range jobs {
		if jobs[i].Status == "queued" {
			jobs[i].Line = lines[jobs[i].ID]
		}
	}
	return rows.Err()
}

// groupJob places a new Radiance image or video beside its lane's waiting jobs on the same model,
// so the line shows each model's work together, as the queue runs it: after the last of them, by
// sharing its place, or ahead of the lane when only a running job is on that model. A lane where a
// job a person moved waits keeps their order, and the new job goes last.
func groupJob(ctx context.Context, tx *sql.Tx, id int64) error {
	_, err := tx.ExecContext(ctx, `WITH lane AS MATERIALIZED (
			SELECT w.status, w.lane IS NOT NULL AS moved, `+placeOf("w")+` AS place,
				w.model=j.model AND w.kind=j.kind AND w.provider=j.provider AS alike
			FROM jobs j JOIN jobs w ON w.account_id=j.account_id AND w.status IN ('queued','running') AND w.id<>j.id
				AND `+laneOf("w")+`=`+laneOf("j")+` WHERE j.id=?1),
		beside AS (SELECT coalesce(max(place) FILTER (WHERE alike AND status='queued'),
			iif(max(alike), min(place) FILTER (WHERE status='queued')-1, NULL)) AS place
			FROM lane HAVING NOT coalesce(max(moved AND status='queued'), 0))
		UPDATE jobs SET queue_position=(SELECT place FROM beside)
		WHERE id=?1 AND provider='radiance' AND kind IN ('image','video') AND (SELECT place FROM beside) IS NOT NULL`, id)
	return err
}
