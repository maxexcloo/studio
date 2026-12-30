package review

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/database"
)

func (s *Service) Undo(ctx context.Context, a accounts.Account, in wire.Named) (plugin.None, error) {
	var cancelled, removed, galleryRemoved []int64
	var unsaved int64
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		c, err := readCard(ctx, tx, a.ID, in.ID)
		if err != nil {
			return err
		}
		var rating *int64
		if err := tx.QueryRowContext(ctx, "SELECT rating_id FROM dream_cards WHERE id=?", in.ID).Scan(&rating); err != nil {
			return err
		}
		if c.Status != "decided" {
			return core.ErrConflict
		}
		var retired bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM dream_members m JOIN media x ON x.id=m.media_id
			WHERE m.card_id=? AND x.deleted_at IS NOT NULL)`, in.ID).Scan(&retired); err != nil {
			return err
		}
		if retired {
			return core.ErrConflict
		}
		rows, err := tx.QueryContext(ctx, `SELECT c.id,c.status,d.job_id FROM dream_cards c LEFT JOIN dream_jobs d ON c.id=d.card_id AND d.active=1
			WHERE c.status!='withdrawn' AND (c.parent_card=?1 OR c.account_id=?2 AND c.status!='decided' AND c.source IN ('remaster','extend')
			AND c.source_id IN (SELECT media_id FROM dream_members WHERE card_id=?1))`, in.ID, a.ID)
		if err != nil {
			return err
		}
		for rows.Next() {
			var child int64
			var state string
			var job *int64
			if err := rows.Scan(&child, &state, &job); err != nil {
				rows.Close()
				return err
			}
			if state == "decided" {
				rows.Close()
				return core.ErrConflict
			}
			if !slices.Contains(removed, child) {
				removed = append(removed, child)
			}
			if job != nil {
				cancelled = append(cancelled, *job)
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()
		if rating != nil {
			if err := s.Taste().Unrate(ctx, tx, a.ID, []int64{*rating}); err != nil {
				return err
			}
		}
		if err := s.restoreVerdicts(ctx, tx, a.ID, in.ID); err != nil {
			return err
		}
		if err := s.Taste().Unpass(ctx, tx, a.ID, in.ID); err != nil {
			return err
		}
		if c.Source == "character" {
			if unsaved, err = s.unsaveCharacter(ctx, tx, a.ID, c); err != nil {
				return err
			}
		}
		hidden, err := tx.QueryContext(ctx, `UPDATE media SET hidden=1 WHERE account_id=? AND hidden=0 AND id IN (
			SELECT m.id FROM dream_jobs d JOIN jobs j ON j.id=d.job_id JOIN media m ON m.job_id=j.id
			WHERE d.card_id=? AND d.active=1) RETURNING id`, a.ID, in.ID)
		if err != nil {
			return err
		}
		if galleryRemoved, err = database.Collect(hidden, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) }); err != nil {
			return err
		}
		// A withdrawn remake or continuation gives up its clip, so one liked again is made again.
		ids, _ := json.Marshal(removed)
		if _, err := tx.ExecContext(ctx, `UPDATE dream_cards SET status='withdrawn',source_id=iif(source IN ('remaster','extend'),NULL,source_id)
			WHERE id IN (SELECT value FROM json_each(?))`, string(ids)); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM dream_steers WHERE card_id=?", in.ID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE dream_cards SET status='ready',verdict='',decided_at=NULL,rating_id=NULL,pass_reason='',decided_by='you',undone_at=? WHERE id=?",
			time.Now().UnixMilli(), in.ID); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return plugin.None{}, err
	}
	for _, job := range cancelled {
		// A job already saving its results can't stop; they are deleted once it finishes.
		if _, err := s.Queue.Cancel(s.Context, a.ID, job); err != nil && !errors.Is(err, failures.ErrFinishing) {
			slog.Warn("Dream could not cancel a withdrawn card's job", "job", job, "error", err)
		}
	}
	s.DiscardWithdrawn(s.Context, a.ID)
	if unsaved != 0 {
		characters.CharacterDeleted.Publish(s.Publish, a.ID, events.RemovedID{ID: unsaved})
	}
	for _, child := range removed {
		plugin.DreamCardChanged.Publish(s.Publish, a.ID, plugin.DreamCard{ID: child, Status: "withdrawn"})
	}
	plugin.DreamCardChanged.Publish(s.Publish, a.ID, plugin.DreamCard{ID: in.ID, Status: "ready", TasteChanged: true, GalleryRemoved: &galleryRemoved})
	s.Signal(a.ID)
	return plugin.None{}, nil
}

// DiscardWithdrawn deletes the results of withdrawn cards' finished jobs, so work that
// finished as its card was withdrawn isn't kept hidden for good.
func (s *Service) DiscardWithdrawn(ctx context.Context, account int64) {
	var ids []int64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT m.id FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id
			JOIN jobs j ON j.id=d.job_id AND j.status='done' JOIN media m ON m.job_id=j.id
			WHERE c.account_id=? AND c.status='withdrawn' AND m.deleted_at IS NULL`, account)
		if err != nil {
			return err
		}
		ids, err = database.Collect(rows, func(rows *sql.Rows) (int64, error) {
			var id int64
			err := rows.Scan(&id)
			return id, err
		})
		return err
	})
	for _, id := range ids {
		if delErr := s.Media.Delete(ctx, account, id); delErr != nil && !errors.Is(delErr, sql.ErrNoRows) {
			err = errors.Join(err, delErr)
		}
	}
	if err != nil && !errors.Is(err, context.Canceled) {
		slog.Warn("Dream could not discard a withdrawn card's results", "error", err)
	}
}

// verdictStands keeps a card's member m whose item x still has the verdict the card's decision set, v
// being the item's newest verdict record: one given since, even the same again, is the person's.
const verdictStands = `x.verdict=iif(m.choice='like','star','hide') AND v.previous=m.previous_verdict
	AND v.id=(SELECT max(id) FROM media_verdicts WHERE media_id=x.id)`

// restoreVerdicts puts back the media verdicts a card's decision set, but for those given anew since,
// and clears its member choices.
func (s *Service) restoreVerdicts(ctx context.Context, tx *sql.Tx, account, card int64) error {
	type set struct {
		media, verdict int64
		previous       string
	}
	held, err := tx.QueryContext(ctx, `SELECT x.id,v.id,m.previous_verdict FROM dream_members m JOIN media x ON x.id=m.media_id
		JOIN media_verdicts v ON v.media_id=x.id WHERE m.card_id=? AND x.account_id=? AND `+verdictStands, card, account)
	if err != nil {
		return err
	}
	standing, err := database.Collect(held, func(rows *sql.Rows) (v set, err error) { return v, rows.Scan(&v.media, &v.verdict, &v.previous) })
	if err != nil {
		return err
	}
	for _, v := range standing {
		if _, err := tx.ExecContext(ctx, "DELETE FROM media_verdicts WHERE id=?", v.verdict); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE media SET verdict=? WHERE id=?", v.previous, v.media); err != nil {
			return err
		}
	}
	_, err = tx.ExecContext(ctx, "UPDATE dream_members SET choice='',previous_verdict=NULL WHERE card_id=?", card)
	return err
}
