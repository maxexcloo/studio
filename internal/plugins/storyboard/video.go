package storyboard

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"

	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/tools"
)

// clips are the shots' clips in playing order, and whether every shot has one that matches it.
func (b storyboard) clips() ([]int64, bool) {
	var ids []int64
	for _, t := range b.Shots {
		if t.Clip == nil || t.ClipStale || t.ClipJob.open() {
			return nil, false
		}
		ids = append(ids, t.Clip.ID)
	}
	return ids, len(ids) > 0
}

// plays reports whether a video is these clips in this order: a lone clip is its own video.
func plays(video int64, references []byte, clips []int64) bool {
	if len(clips) == 1 {
		return video == clips[0]
	}
	var joined []provenance.Reference
	return json.Unmarshal(references, &joined) == nil &&
		slices.EqualFunc(joined, clips, func(r provenance.Reference, id int64) bool { return r.ID == id })
}

type videoForm struct {
	named
	// Shots are those to make a new clip for; without any, every shot lacking one that matches it.
	Shots []int64 `json:"shots,omitempty"`
}

// makeVideo queues a clip from each shot's approved still, then has them joined in order once the
// last is made. Nothing starts until every shot's current still is approved.
func (s *service) makeVideo(ctx context.Context, a accounts.Account, in videoForm) (storyboard, error) {
	board, cast, err := s.withCast(ctx, a, in.ID)
	if err != nil {
		return storyboard{}, err
	}
	if len(board.Shots) == 0 {
		return storyboard{}, plugin.InputError("Give the storyboard a shot first")
	}
	if slices.ContainsFunc(board.Shots, func(t shot) bool { return !t.Approved }) {
		return storyboard{}, plugin.ConflictError("Approve every shot's still before making the video")
	}
	var shots []shot
	making := false
	for _, t := range board.Shots {
		making = making || t.ClipJob.open()
		if len(in.Shots) == 0 && !t.ClipJob.open() && (t.Clip == nil || t.ClipStale) || slices.Contains(in.Shots, t.ID) {
			if t.ClipJob.open() {
				return storyboard{}, plugin.ConflictError("That shot's clip is already being made")
			}
			shots = append(shots, t)
		}
	}
	if slices.ContainsFunc(in.Shots, func(id int64) bool { return !slices.ContainsFunc(shots, func(t shot) bool { return t.ID == id }) }) {
		return storyboard{}, plugin.Missing(sql.ErrNoRows, notFound)
	}
	join := func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE storyboards SET joining=1,video_error='' WHERE id=?", board.ID)
		return err
	}
	if len(shots) == 0 {
		if making || board.Joining {
			return storyboard{}, plugin.ConflictError("The video is already being made")
		}
		if board.Video != nil && !board.VideoStale {
			return storyboard{}, plugin.ConflictError("The video is up to date")
		}
		return s.save(ctx, a, board.ID, join)
	}
	wanted := make([]generation.Shot, len(shots))
	for i, t := range shots {
		wanted[i] = t.wanted(cast)
		wanted[i].Still = t.Still.ID
	}
	jobs, err := tools.Shots(ctx, s.Services, a, board.VideoModel, board.Aspect, wanted)
	if err != nil {
		return storyboard{}, err
	}
	return s.queue(ctx, a, board, jobs, func(tx *sql.Tx, i int, job int64) (*shotJob, error) {
		if _, err := tx.ExecContext(ctx, "UPDATE storyboard_shots SET clip=?,clip_job=?,clip_still=?,clip_stale=0 WHERE id=?",
			shots[i].Clip.id(), job, shots[i].Still.ID, shots[i].ID); err != nil {
			return nil, err
		}
		return shots[i].ClipJob, join(tx)
	})
}

// wake has the joiner look for storyboards whose clips are all made.
func (s *service) wake() {
	select {
	case s.woken <- struct{}{}:
	default:
	}
}

func (s *service) jobDone(_ int64, value any) {
	if job, ok := value.(jobs.Job); ok && job.Kind == "video" {
		s.wake()
	}
}

// joiner joins the clips of every storyboard waiting for its last, those a restart left among them.
func (s *service) joiner(ctx context.Context) {
	for {
		if err := s.joinReady(ctx); err != nil && ctx.Err() == nil {
			slog.Error("join storyboards' clips", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-s.woken:
		}
	}
}

func (s *service) joinReady(ctx context.Context) error {
	type waiting struct{ account, id int64 }
	var all []waiting
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT account_id,id FROM storyboards WHERE joining ORDER BY updated_at")
		if err != nil {
			return err
		}
		all, err = database.Collect(rows, func(rows *sql.Rows) (w waiting, err error) { return w, rows.Scan(&w.account, &w.id) })
		return err
	}); err != nil {
		return err
	}
	// One that can't be joined holds up no other.
	var failed error
	for _, w := range all {
		failed = errors.Join(failed, s.join(ctx, w.account, w.id))
	}
	return failed
}

// join makes a storyboard's video from its clips once all are made. The storyboard may change
// meanwhile, so it stays waiting unless its clips are still the ones joined.
func (s *service) join(ctx context.Context, account, id int64) error {
	board, err := s.board(ctx, account, id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	} else if err != nil {
		return err
	}
	clips, ready := board.clips()
	if !ready {
		return nil
	}
	video, failure := int64(0), ""
	switch {
	case board.Video != nil && !board.VideoStale:
		video = board.Video.ID
	case len(clips) == 1:
		video = clips[0]
	default:
		if video, err = s.joined(ctx, account, board, clips); ctx.Err() != nil {
			// Studio is stopping: the next start joins them.
			return ctx.Err()
		} else if refused, ok := errors.AsType[media.EditRefusal](err); ok {
			failure = refused.Error()
		} else if err != nil {
			slog.Error("join a storyboard's clips", "storyboard", id, "error", err)
			failure = "Studio couldn't join the clips"
		}
	}
	again := false
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		now, err := read(ctx, tx, account, id)
		if err != nil {
			return err
		}
		latest, ready := now.clips()
		waits := !ready || !slices.Equal(latest, clips)
		again = ready && waits
		if waits {
			failure = ""
		}
		_, err = tx.ExecContext(ctx, "UPDATE storyboards SET video=coalesce(nullif(?,0),video),video_error=?,joining=? WHERE id=?", video, failure, waits, id)
		return err
	})
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	} else if err != nil {
		return err
	}
	if again {
		s.wake()
	}
	s.changed(account, id)
	return nil
}

// joined is the video of a storyboard's clips in order: the one already made of them, as when Studio
// stopped before noting it or the shots moved back, else a new one.
func (s *service) joined(ctx context.Context, account int64, board storyboard, clips []int64) (int64, error) {
	var found int64
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id,settings->'$.references' FROM media
			WHERE account_id=? AND origin_ref=? AND action='video-edit' AND deleted_at IS NULL ORDER BY id DESC`, account, refOf(board.ID))
		if err != nil {
			return err
		}
		_, err = database.Collect(rows, func(rows *sql.Rows) (none struct{}, err error) {
			var id int64
			var references []byte
			if err = rows.Scan(&id, &references); err == nil && found == 0 && plays(id, references, clips) {
				found = id
			}
			return none, err
		})
		return err
	}); err != nil || found != 0 {
		return found, err
	}
	video, err := s.Media.JoinClips(ctx, account, clips, provenance.Origin{Kind: provenance.OriginComposer, Ref: refOf(board.ID)})
	if err != nil {
		return 0, err
	}
	if board.Title != "" {
		// It is made either way, so a title it can't take only goes without.
		if titled, err := s.Store.Items.EditMedia(ctx, account, video.ID, &board.Title, nil); err != nil {
			slog.Error("title a storyboard's video", "storyboard", board.ID, "error", err)
		} else {
			items.MediaUpdated.Publish(s.Publish, account, titled)
		}
	}
	return video.ID, nil
}
