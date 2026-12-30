package storyboard

import (
	"context"
	"database/sql"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

const (
	defaultWritten = 6
	maxWritten     = 20
	// writeTimeout ends a write whose text model never answers, so another can start.
	writeTimeout = 10 * time.Minute
)

var (
	errHasShots error = plugin.ConflictError("This storyboard already has shots")
	errWriting  error = plugin.ConflictError("This storyboard's shots are already being written")
)

type writeForm struct {
	named
	// Count is how many shots to write, 6 when left out.
	Count int `json:"count,omitempty"`
	// Replace lets the new shots take the place of those it has.
	Replace bool `json:"replace,omitempty"`
}

// write has the account's text model write a storyboard's shots from its brief and characters, and its
// title where it has none. It finishes though whoever asked has gone, as after a reload.
func (s *service) write(ctx context.Context, a accounts.Account, in writeForm) (storyboard, error) {
	if in.Count == 0 {
		in.Count = defaultWritten
	}
	if in.Count < 1 || in.Count > maxWritten {
		return storyboard{}, plugin.InputError(fmt.Sprintf("Write 1 to %d shots at a time", maxWritten))
	}
	var board storyboard
	var cast []characters.Character
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		if board, err = read(ctx, tx, a.ID, in.ID); err != nil {
			return err
		}
		var ids []int64
		for _, c := range board.Characters {
			ids = append(ids, c.ID)
		}
		cast, err = characters.CharactersByID(ctx, tx, a.ID, ids)
		return err
	}); err != nil {
		return storyboard{}, plugin.Missing(err, notFound)
	}
	if board.Brief == "" {
		return storyboard{}, plugin.InputError("Give the storyboard a brief to write from")
	}
	if len(board.Shots) > 0 && !in.Replace {
		return storyboard{}, errHasShots
	}
	if !s.start(in.ID) {
		return storyboard{}, errWriting
	}
	s.changed(a.ID, in.ID)
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), writeTimeout)
	defer cancel()
	ctx, writers := radiance.WithWriters(ctx)
	written, err := s.Writer().Shots(ctx, a, domains.ShotBrief{Brief: board.Brief, Count: in.Count, Characters: cast, ImageModel: board.ImageModel, VideoModel: board.VideoModel})
	s.finish(in.ID)
	if err != nil {
		s.changed(a.ID, in.ID)
		return storyboard{}, err
	}
	var history provenance.PromptHistory
	if written.Idea.Prompt != "" {
		history = history.With(written.Idea)
	}
	shots := make([]shotInput, len(written.Shots))
	for i, t := range written.Shots {
		shots[i] = shotInput{Prompt: t.Prompt, Camera: t.Camera, Seconds: min(max(int(math.Round(t.Seconds)), 0), settings.MaxVideoSeconds),
			history: history.With(provenance.PromptStep{Step: provenance.StepWritten, Model: writers.Last(), Prompt: words(t.Prompt, t.Camera)})}
		for _, c := range cast {
			if slices.ContainsFunc(t.Characters, func(name string) bool { return strings.EqualFold(strings.TrimSpace(name), c.Name) }) {
				shots[i].Characters = append(shots[i].Characters, c.ID)
			}
		}
	}
	return s.save(ctx, a, in.ID, func(tx *sql.Tx) error {
		if in.Replace {
			if _, err := tx.ExecContext(ctx, "DELETE FROM storyboard_shots WHERE storyboard_id=?", in.ID); err != nil {
				return err
			}
		} else {
			// Shots added by hand meanwhile stay.
			var has bool
			if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM storyboard_shots WHERE storyboard_id=?)", in.ID).Scan(&has); err != nil {
				return err
			}
			if has {
				return errHasShots
			}
		}
		if _, err := tx.ExecContext(ctx, "UPDATE storyboards SET title=? WHERE id=? AND title=''", written.Title, in.ID); err != nil {
			return err
		}
		// A character deleted meanwhile leaves its shots.
		current, err := characters.CharactersByID(ctx, tx, a.ID, castIDs(cast))
		if err != nil {
			return err
		}
		for i := range shots {
			shots[i].Characters = slices.DeleteFunc(shots[i].Characters, func(id int64) bool {
				return !slices.Contains(castIDs(current), id)
			})
		}
		return s.insertShots(ctx, tx, a.ID, in.ID, shots)
	})
}

func castIDs(cast []characters.Character) []int64 {
	ids := make([]int64, len(cast))
	for i, c := range cast {
		ids[i] = c.ID
	}
	return ids
}

func (s *service) start(id int64) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.writing[id] {
		return false
	}
	s.writing[id] = true
	return true
}

func (s *service) finish(id int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.writing, id)
}
