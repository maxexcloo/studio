package quality

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"time"

	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/seeing"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
)

const (
	// lookWithin is how long a character waits for a vision model to answer about a picture once one
	// was asked, after which, as after reviewAttempts, the picture stands as it came.
	lookWithin = 24 * time.Hour
	// lookAgain is how long a look waits after Radiance was too busy for it.
	lookAgain = 10 * time.Minute
)

// LookAtCharacter has the vision model look at each finished picture of a character being made that it
// hasn't answered for, and sets aside those with a plain fault (keepLook). It reports whether that
// changed anything, and when to look again where a picture still waits for an answer.
//
// It goes between Dream's runs, as its writing does, rather than in Upkeep's hours, as the next
// pictures are made from these.
func (s *Service) LookAtCharacter(ctx context.Context, a accounts.Account, c wire.Card, now time.Time) (changed bool, again time.Time, err error) {
	vision := s.Vision()
	if vision == "" || !s.Switches.DreamReviews || c.Character == nil {
		return false, time.Time{}, nil
	}
	for _, job := range c.Jobs {
		if job.Status != "done" || len(job.Media) == 0 {
			continue
		}
		picture := job.Media[0]
		waits, due, err := s.awaitsLook(ctx, picture, now)
		if err != nil {
			return changed, again, err
		}
		if !waits {
			continue
		}
		if !due.After(now) {
			seen, err := s.look(ctx, a, vision, job.Label, c.Character.Appearance, picture)
			if ctx.Err() != nil {
				return changed, again, ctx.Err()
			}
			if err == nil {
				if err = s.keepLook(ctx, a.ID, c, job, picture.ID, seen, now); err != nil {
					return changed, again, err
				}
				changed = true
				continue
			}
			slog.Warn("Dream could not look at a character's picture", "account", a.ID, "card", c.ID, "media", picture.ID, "error", err)
			if due, err = s.lookLater(ctx, picture.ID, radiance.Busy(err), now); err != nil {
				return changed, again, err
			}
			if due.IsZero() {
				continue
			}
		}
		if again.IsZero() || due.Before(again) {
			again = due
		}
	}
	return changed, again, nil
}

// awaitsLook reports whether a picture still waits for a look, and when it may next be asked for.
func (s *Service) awaitsLook(ctx context.Context, picture items.Media, now time.Time) (waits bool, due time.Time, err error) {
	var at int64
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, "SELECT coalesce(due,0),whole IS NULL AND attempts<? FROM dream_quality WHERE media_id=?", reviewAttempts, picture.ID).Scan(&at, &waits)
		if errors.Is(err, sql.ErrNoRows) {
			waits = true
			return nil
		}
		return err
	})
	if at != 0 && waits && now.Sub(time.UnixMilli(picture.CreatedAt)) >= lookWithin {
		return false, due, s.standUnchecked(ctx, picture.ID)
	}
	return waits, time.UnixMilli(at), err
}

// standUnchecked has a picture wait for no other look, and says so once.
func (s *Service) standUnchecked(ctx context.Context, media int64) error {
	slog.Warn("Dream shows a character's picture no vision model could check", "media", media)
	return s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE dream_quality SET attempts=?,due=NULL WHERE media_id=?", reviewAttempts, media)
		return err
	})
}

// CharacterFaults reads how often each model's pictures of characters had a fault over qualityDays, for
// anyone. One fault in two looks more than it had stands in for what isn't known, so a model never
// tried comes before one that fails more often than not, and no single picture decides.
func (s *Service) CharacterFaults(ctx context.Context) (share func(model string) float64, err error) {
	shares := map[string]float64{}
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT x.model,(sum(q.whole=0)+1.0)/(count(*)+2) FROM dream_quality q JOIN media x ON x.id=q.media_id
			WHERE q.whole IS NOT NULL AND x.created_at>=? AND EXISTS(SELECT 1 FROM dream_jobs d JOIN dream_cards c ON c.id=d.card_id
				WHERE d.job_id=x.job_id AND c.source='character') GROUP BY x.model`, time.Now().AddDate(0, 0, -qualityDays).UnixMilli())
		if err != nil {
			return err
		}
		_, err = database.Collect(rows, func(rows *sql.Rows) (none struct{}, err error) {
			var model string
			var share float64
			err = rows.Scan(&model, &share)
			shares[model] = share
			return none, err
		})
		return err
	})
	return func(model string) float64 {
		if share, ok := shares[model]; ok {
			return share
		}
		return .5
	}, err
}

func (s *Service) look(ctx context.Context, a accounts.Account, vision, role, appearance string, picture items.Media) (seeing.Seen, error) {
	image, err := s.Media.ThumbnailURL(picture, 1<<20)
	if err != nil {
		return seeing.Seen{}, err
	}
	ctx, cancel := context.WithTimeout(radiance.WithBackground(choosing.WithAccount(ctx, a)), writer.WriterWait)
	defer cancel()
	return seeing.Eye{Server: s.Radiance, Model: vision}.Character(ctx, role, appearance, image)
}

// lookLater notes a look that failed, which counts unless Radiance was only busy, and answers when
// to try again: never, the zero time, once reviewAttempts have failed.
func (s *Service) lookLater(ctx context.Context, media int64, busy bool, now time.Time) (due time.Time, err error) {
	due, failed := now.Add(time.Minute), 1
	if busy {
		due, failed = now.Add(lookAgain), 0
	}
	var attempts int
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO dream_quality(media_id,attempts,due) VALUES (?1,?2,?3)
			ON CONFLICT(media_id) DO UPDATE SET attempts=attempts+?2,due=?3 RETURNING attempts`, media, failed, due.UnixMilli()).Scan(&attempts)
	})
	if err != nil || attempts < reviewAttempts {
		return due, err
	}
	return time.Time{}, s.standUnchecked(ctx, media)
}

// keepLook records what the vision model said of a character's picture, and sets a faulty one aside:
// it leaves the character for a card of its own, which Discards lists as Dream's own Glitch, so it
// teaches nothing and the character can be judged, undone or dropped without it. The first of a role
// is made again, and leaves that one alone to count towards the day's limit.
func (s *Service) keepLook(ctx context.Context, account int64, c wire.Card, job wire.CardJob, media int64, seen seeing.Seen, now time.Time) error {
	var aside int64
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_quality(media_id,whole,fault) VALUES (?,?,?)
			ON CONFLICT(media_id) DO UPDATE SET whole=excluded.whole,fault=excluded.fault,due=NULL`, media, seen.Whole, seen.Fault); err != nil || seen.Whole {
			return err
		}
		// Read again, as the same look may have set another picture aside.
		var raw []byte
		err := tx.QueryRowContext(ctx, "SELECT inputs FROM dream_cards WHERE id=? AND status='generating'", c.ID).Scan(&raw)
		if errors.Is(err, sql.ErrNoRows) {
			return core.ErrConflict
		}
		var in wire.Inputs
		if err == nil {
			err = json.Unmarshal(raw, &in)
		}
		if err != nil {
			return err
		}
		who := in.Character
		again := len(who.Faults[job.Label]) == 0
		if who.Faults == nil {
			who.Faults = map[string][]string{}
		}
		who.Faults[job.Label] = append(who.Faults[job.Label], seen.Fault)
		faults, _ := json.Marshal(who.Faults)
		if _, err := tx.ExecContext(ctx, "UPDATE dream_cards SET inputs=json_set(inputs,'$.character.faults',json(?)) WHERE id=?", string(faults), c.ID); err != nil {
			return err
		}
		alone, _ := json.Marshal(wire.Inputs{Title: in.Title, Model: job.Model, Character: &wire.CharacterInput{Name: who.Name, Appearance: who.Appearance}})
		if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,members,source,kind,status,verdict,pass_reason,decided_by,decided_at,prompt,reason,created_at,provider,inputs)
			SELECT account_id,'single',1,source,kind,'decided','dislike','glitch','dream',?2,prompt,reason,?2,provider,?3 FROM dream_cards WHERE id=?1 RETURNING id`,
			c.ID, now.UnixMilli(), string(alone)).Scan(&aside); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE dream_jobs SET card_id=?,remade=? WHERE job_id=?", aside, again, job.ID); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO dream_members(card_id,media_id,choice) VALUES (?,?,'pass')", aside, media)
		return err
	})
	if err != nil || aside == 0 {
		return err
	}
	slog.Info("Dream set aside a character's picture", "account", account, "card", c.ID, "role", job.Label, "model", job.Model, "fault", seen.Fault)
	plugin.DreamCardChanged.Publish(s.Publish, account, plugin.DreamCard{ID: aside, Status: "decided", GalleryAdded: &[]int64{}})
	return nil
}
