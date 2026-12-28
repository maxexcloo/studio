package storyboard

import (
	"cmp"
	"context"
	"database/sql"
	"fmt"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/tools"
)

// aspects are the shapes video models make.
var aspects = []string{"16:9", "9:16", "3:2", "2:3", "4:3", "3:4", "1:1"}

var errChanged error = plugin.ConflictError("The storyboard has just changed; try again")

type picture struct {
	ID     int64 `json:"id"`
	Width  int   `json:"width"`
	Height int   `json:"height"`
}

// stillJob is the work on a shot's next still, until it is done.
type stillJob struct {
	ID int64 `json:"id"`
	// First is the job this one runs again, or its own ID.
	First  int64  `json:"first"`
	Status string `json:"status"`
	Error  string `json:"error,omitempty"`
}

func (j *stillJob) open() bool {
	return j != nil && slices.Contains([]string{"queued", "running", "cancelling"}, j.Status)
}

// lacking reports whether a shot has no still that matches it, nor one being made.
func (t shot) lacking() bool { return !t.Job.open() && (t.Still == nil || t.Stale) }

// madeStill and keptStill select from storyboard_shots t what its still_job made and the still it
// had before that.
const (
	madeStill = `(SELECT m.id FROM jobs j JOIN media m ON m.job_id=j.id
		WHERE (j.id=t.still_job OR j.retry_of=t.still_job) AND m.deleted_at IS NULL ORDER BY m.id DESC LIMIT 1)`
	keptStill = `(SELECT id FROM media WHERE id=t.still AND deleted_at IS NULL)`
)

type stillsForm struct {
	named
	// Shots are those to make a new still for; without any, every shot lacking one that matches it.
	Shots []int64 `json:"shots,omitempty"`
}

// makeStills queues one picture for each shot, with its characters, taking back only those shots'
// approval. A shot keeps the still it has until the new one is made.
func (s *service) makeStills(ctx context.Context, a store.Account, in stillsForm) (storyboard, error) {
	var board storyboard
	var cast []store.Character
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		if board, err = read(ctx, tx, a.ID, in.ID); err != nil {
			return err
		}
		var ids []int64
		for _, t := range board.Shots {
			for _, c := range t.Characters {
				ids = append(ids, c.ID)
			}
		}
		cast, err = store.CharactersByID(ctx, tx, a.ID, ids)
		return err
	}); err != nil {
		return storyboard{}, plugin.Missing(err, notFound)
	}
	var shots []shot
	for _, t := range board.Shots {
		if len(in.Shots) == 0 && t.lacking() || slices.Contains(in.Shots, t.ID) {
			if t.Job.open() {
				return storyboard{}, plugin.ConflictError("That shot's still is already being made")
			}
			shots = append(shots, t)
		}
	}
	switch {
	case len(board.Shots) == 0:
		return storyboard{}, plugin.InputError("Give the storyboard a shot first")
	case len(in.Shots) == 0 && len(shots) == 0:
		return storyboard{}, plugin.ConflictError("Every shot has its still")
	case slices.ContainsFunc(in.Shots, func(id int64) bool { return !slices.ContainsFunc(shots, func(t shot) bool { return t.ID == id }) }):
		return storyboard{}, plugin.Missing(sql.ErrNoRows, notFound)
	}
	stills := make([]tools.Still, len(shots))
	for i, t := range shots {
		stills[i].Prompt, stills[i].History = words(t.Prompt, t.Camera), t.history
		for _, c := range cast {
			if slices.ContainsFunc(t.Characters, func(p person) bool { return p.ID == c.ID }) {
				stills[i].Characters = append(stills[i].Characters, c)
			}
		}
	}
	jobs, err := tools.Stills(ctx, s.Services, a, board.ImageModel, board.Aspect, stills)
	if err != nil {
		return storyboard{}, err
	}
	// A chat's stills join its reply's; any others gather in one set and lead back to the storyboard.
	from, run := queue.From(ctx), queue.Run(ctx)
	origin, ref := cmp.Or(from.Kind, store.OriginComposer), from.Ref
	var set *int64
	if origin != "chat" {
		ref, run = fmt.Sprintf("storyboard:%d", in.ID), ""
		id, err := s.Store.NamedSet(ctx, a.ID, origin, ref)
		if err != nil {
			return storyboard{}, err
		}
		set = &id
	}
	for i := range jobs {
		jobs[i].Origin, jobs[i].OriginRef, jobs[i].OriginDetail = origin, ref, from.Detail
		jobs[i].Run, jobs[i].SetID = run, set
		if set != nil {
			jobs[i].SetTitle = board.Title
		}
	}
	err = s.Queue.AdmitRecorded(ctx, a, jobs, func(ctx context.Context, tx *sql.Tx, jobs []store.Job) error {
		now := time.Now().UnixMilli()
		result, err := tx.ExecContext(ctx, "UPDATE storyboards SET updated_at=max(?,updated_at+1) WHERE account_id=? AND id=? AND updated_at=?",
			now, a.ID, in.ID, board.UpdatedAt)
		if err != nil {
			return err
		}
		if n, err := result.RowsAffected(); err != nil || n != 1 {
			return cmp.Or(err, errChanged)
		}
		for i, job := range jobs {
			var kept *int64
			if shots[i].Still != nil {
				kept = &shots[i].Still.ID
			}
			if _, err := tx.ExecContext(ctx, "UPDATE storyboard_shots SET still=?,still_job=?,stale=0,approved=NULL WHERE id=?",
				kept, job.ID, shots[i].ID); err != nil {
				return err
			}
			// The attempt it replaces leaves the queue's failed list, as a retry's does.
			if old := shots[i].Job; old != nil {
				if _, err := tx.ExecContext(ctx, "UPDATE jobs SET archived_at=? WHERE id=? AND archived_at IS NULL", now, old.ID); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		return storyboard{}, err
	}
	s.changed(a.ID, in.ID)
	return s.detail(ctx, a, in.named)
}

type approvalForm struct {
	named
	// Stills are the pictures approved, each the still its shot has now.
	Stills []int64 `json:"stills"`
	// Withdraw takes their approval back instead.
	Withdraw bool `json:"withdraw,omitempty"`
}

// approve approves shots' stills by the pictures seen, so one made since is never approved unseen.
func (s *service) approve(ctx context.Context, a store.Account, in approvalForm) (storyboard, error) {
	if len(in.Stills) == 0 {
		return storyboard{}, plugin.InputError("Give the stills to approve")
	}
	return s.save(ctx, a, in.ID, func(tx *sql.Tx) error {
		board, err := read(ctx, tx, a.ID, in.ID)
		if err != nil {
			return err
		}
		for _, still := range in.Stills {
			at := slices.IndexFunc(board.Shots, func(t shot) bool { return t.Still != nil && t.Still.ID == still && !t.Job.open() })
			if at < 0 {
				return plugin.ConflictError("That still is no longer its shot's")
			}
			if in.Withdraw {
				_, err = tx.ExecContext(ctx, "UPDATE storyboard_shots SET approved=NULL WHERE id=?", board.Shots[at].ID)
			} else {
				// Approving settles which picture is the shot's, whatever became of a later attempt.
				_, err = tx.ExecContext(ctx, "UPDATE storyboard_shots SET still=?1,approved=?1,still_job=NULL,stale=0 WHERE id=?2", still, board.Shots[at].ID)
			}
			if err != nil {
				return err
			}
		}
		return nil
	})
}
