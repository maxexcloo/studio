package storyboard

import (
	"cmp"
	"context"
	"database/sql"
	"fmt"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/tools"
)

// aspects are the shapes video models make.
var aspects = []string{"16:9", "9:16", "3:2", "2:3", "4:3", "3:4", "1:1"}

var errChanged error = plugin.ConflictError("The storyboard has just changed; try again")

type picture struct {
	ID     int64 `json:"id"`
	Width  int   `json:"width"`
	Height int   `json:"height"`
	// Duration is a clip's or the video's length in seconds.
	Duration float64 `json:"duration,omitempty"`
}

// shotJob is the work on a shot's next still or clip, until it is done.
type shotJob struct {
	ID int64 `json:"id"`
	// First is the job this one runs again, or its own ID.
	First  int64  `json:"first"`
	Status string `json:"status"`
	Error  string `json:"error,omitempty"`
}

func (j *shotJob) open() bool {
	return j != nil && slices.Contains([]string{"queued", "running", "cancelling"}, j.Status)
}

// undone is the work unless it is done, when what it made says so.
func (j *shotJob) undone() *shotJob {
	if j != nil && j.Status == "done" {
		return nil
	}
	return j
}

// lacking reports whether a shot has no still that matches it, nor one being made.
func (t shot) lacking() bool { return !t.Job.open() && (t.Still == nil || t.Stale) }

// lastMade and kept select from storyboard_shots t what a still's or clip's job made, and the one
// there was before that; lastJob selects the latest attempt.
func lastMade(what string) string {
	return `(SELECT m.id FROM jobs j JOIN media m ON m.job_id=j.id
		WHERE (j.id=t.` + what + `_job OR j.retry_of=t.` + what + `_job) AND m.deleted_at IS NULL ORDER BY m.id DESC LIMIT 1)`
}

func kept(what string) string {
	return `(SELECT id FROM media WHERE id=t.` + what + ` AND deleted_at IS NULL)`
}

func lastJob(what string) string {
	return `(SELECT json_object('id',id,'first',t.` + what + `_job,'status',iif(retry_at>0,'queued',status),'error',iif(retry_at>0,'',error))
		 FROM jobs WHERE id=t.` + what + `_job OR retry_of=t.` + what + `_job ORDER BY id DESC LIMIT 1)`
}

type stillsForm struct {
	named
	// Shots are those to make a new still for; without any, every shot lacking one that matches it.
	Shots []int64 `json:"shots,omitempty"`
}

// makeStills queues one picture for each shot, with its characters, taking back only those shots'
// approval. A shot keeps the still it has until the new one is made.
func (s *service) makeStills(ctx context.Context, a accounts.Account, in stillsForm) (storyboard, error) {
	board, cast, err := s.withCast(ctx, a, in.ID)
	if err != nil {
		return storyboard{}, err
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
	wanted := make([]generation.Shot, len(shots))
	for i, t := range shots {
		wanted[i] = t.wanted(cast)
	}
	jobs, err := tools.Shots(ctx, s.Services, a, board.ImageModel, board.Aspect, wanted)
	if err != nil {
		return storyboard{}, err
	}
	return s.queue(ctx, a, board, jobs, func(tx *sql.Tx, i int, job int64) (*shotJob, error) {
		_, err := tx.ExecContext(ctx, "UPDATE storyboard_shots SET still=?,still_job=?,stale=0,approved=NULL WHERE id=?",
			shots[i].Still.id(), job, shots[i].ID)
		return shots[i].Job, err
	})
}

// id is the picture's ID, or nil for none.
func (p *picture) id() *int64 {
	if p == nil {
		return nil
	}
	return &p.ID
}

// wanted is what a shot asks of a model, with the characters of cast that are in it.
func (t shot) wanted(cast []characters.Character) generation.Shot {
	out := generation.Shot{Prompt: words(t.Prompt, t.Camera), History: t.history, Seconds: t.Seconds}
	for _, c := range cast {
		if slices.ContainsFunc(t.Characters, func(p person) bool { return p.ID == c.ID }) {
			out.Characters = append(out.Characters, c)
		}
	}
	return out
}

// withCast reads a storyboard and the characters in its shots.
func (s *service) withCast(ctx context.Context, a accounts.Account, id int64) (board storyboard, cast []characters.Character, err error) {
	err = s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		if board, err = read(ctx, tx, a.ID, id); err != nil {
			return err
		}
		var ids []int64
		for _, t := range board.Shots {
			for _, c := range t.Characters {
				ids = append(ids, c.ID)
			}
		}
		cast, err = characters.CharactersByID(ctx, tx, a.ID, ids)
		return err
	})
	return board, cast, plugin.Missing(err, notFound)
}

// queue admits jobs for a storyboard's shots unless it has changed since board was read. link ties
// the job at each place to its shot and answers the attempt it replaces.
func (s *service) queue(ctx context.Context, a accounts.Account, board storyboard, batch []jobs.Job, link func(tx *sql.Tx, i int, job int64) (*shotJob, error)) (storyboard, error) {
	// A chat's results join its reply's; any others gather in one set and lead back to the storyboard.
	from, run := jobrequest.From(ctx), jobrequest.Run(ctx)
	origin, ref := cmp.Or(from.Kind, provenance.OriginComposer), from.Ref
	var set *int64
	if origin != "chat" {
		ref, run = refOf(board.ID), ""
		id, err := s.Store.Items.NamedSet(ctx, a.ID, origin, ref)
		if err != nil {
			return storyboard{}, err
		}
		set = &id
	}
	for i := range batch {
		batch[i].Origin, batch[i].OriginRef, batch[i].OriginDetail = origin, ref, from.Detail
		batch[i].Run, batch[i].SetID = run, set
		if set != nil {
			batch[i].SetTitle = board.Title
		}
	}
	err := s.Queue.AdmitRecorded(ctx, a, batch, func(ctx context.Context, tx *sql.Tx, jobs []jobs.Job) error {
		if err := touch(ctx, tx, a, board); err != nil {
			return err
		}
		for i, job := range jobs {
			old, err := link(tx, i, job.ID)
			if err != nil {
				return err
			}
			if old == nil {
				continue
			}
			// The attempt it replaces leaves the queue's failed list, as a retry's does.
			if _, err := tx.ExecContext(ctx, "UPDATE jobs SET archived_at=? WHERE id=? AND archived_at IS NULL", time.Now().UnixMilli(), old.ID); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return storyboard{}, err
	}
	s.changed(a.ID, board.ID)
	return s.detail(ctx, a, named{board.ID})
}

func refOf(id int64) string { return fmt.Sprintf("storyboard:%d", id) }

// touch marks a storyboard changed, refusing when it already has been since board was read.
func touch(ctx context.Context, tx *sql.Tx, a accounts.Account, board storyboard) error {
	result, err := tx.ExecContext(ctx, "UPDATE storyboards SET updated_at=max(?,updated_at+1) WHERE account_id=? AND id=? AND updated_at=?",
		time.Now().UnixMilli(), a.ID, board.ID, board.UpdatedAt)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		return cmp.Or(err, errChanged)
	}
	return nil
}

type approvalForm struct {
	named
	// Stills are the pictures approved, each the still its shot has now.
	Stills []int64 `json:"stills"`
	// Withdraw takes their approval back instead.
	Withdraw bool `json:"withdraw,omitempty"`
}

// approve approves shots' stills by the pictures seen, so one made since is never approved unseen.
func (s *service) approve(ctx context.Context, a accounts.Account, in approvalForm) (storyboard, error) {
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
