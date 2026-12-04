package taste

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"net/http"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

type rating struct {
	WinnerID int64   `json:"winnerId,omitempty"`
	OtherID  int64   `json:"otherId,omitempty"`
	SetID    string  `json:"setId,omitempty"`
	Score    float64 `json:"score,omitempty"`
}

func (s *service) addRating(w http.ResponseWriter, r *http.Request, a store.Account) {
	var vote rating
	if !plugin.Decode(w, r, &vote) {
		return
	}
	pair := vote.WinnerID > 0 && vote.OtherID > 0 && vote.WinnerID != vote.OtherID && vote.SetID == "" && vote.Score == 0
	set := vote.WinnerID == 0 && vote.OtherID == 0 && vote.SetID != "" && math.Abs(vote.Score) > 0 && math.Abs(vote.Score) <= 1
	if !pair && !set {
		plugin.Problem(w, 400, "Choose a winner and another item, or provide a set ID and a non-zero score from −1 to 1")
		return
	}
	ctx := r.Context()
	var id int64
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "INSERT INTO taste_ratings(account_id,created_at) VALUES (?,?) RETURNING id",
			a.ID, time.Now().UnixMilli()).Scan(&id); err != nil {
			return err
		}
		if pair {
			result, err := tx.ExecContext(ctx, `INSERT INTO taste_choices
				SELECT ?, id, 1 FROM media WHERE id=? AND account_id=? AND deleted_at IS NULL
				  AND EXISTS (SELECT 1 FROM media WHERE id=? AND account_id=? AND deleted_at IS NULL)`,
				id, vote.WinnerID, a.ID, vote.OtherID, a.ID)
			return inserted(result, err)
		}
		result, err := tx.ExecContext(ctx, `INSERT INTO taste_choices
			SELECT ?, id, ? / count(*) OVER () FROM media WHERE account_id=? AND set_id=? AND deleted_at IS NULL`,
			id, vote.Score, a.ID, vote.SetID)
		return inserted(result, err)
	})
	if respond(w, err) {
		s.Publish(a.ID, "changed", map[string]any{"ratingId": id, "action": "rated"})
		plugin.JSON(w, 201, map[string]int64{"id": id})
	}
}

func inserted(result sql.Result, err error) error {
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n == 0 {
		return sql.ErrNoRows
	}
	return err
}

func (s *service) undoRating(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		plugin.Problem(w, 400, "Invalid rating ID")
		return
	}
	err = s.Store.Write(r.Context(), func(tx *sql.Tx) error {
		return inserted(tx.ExecContext(r.Context(), "DELETE FROM taste_ratings WHERE id=? AND account_id=?", id, a.ID))
	})
	if respond(w, err) {
		s.Publish(a.ID, "changed", map[string]any{"ratingId": id, "action": "undone"})
		w.WriteHeader(204)
	}
}

func (s *service) reset(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "DELETE FROM taste_ratings WHERE account_id=?", a.ID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM taste_work WHERE account_id=?", a.ID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM taste_vectors WHERE account_id=?", a.ID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO taste_resets VALUES (?, coalesce(
			(SELECT seq FROM sqlite_sequence WHERE name='media_verdicts'), 0))
			ON CONFLICT(account_id) DO UPDATE SET verdict_cursor=excluded.verdict_cursor`, a.ID)
		return err
	})
	if respond(w, err) {
		s.Publish(a.ID, "changed", map[string]string{"action": "reset"})
		w.WriteHeader(204)
	}
}

func respond(w http.ResponseWriter, err error) bool {
	switch {
	case err == nil:
		return true
	case errors.Is(err, sql.ErrNoRows):
		plugin.Problem(w, 404, "Taste item not found")
	case errors.Is(err, store.ErrForbidden), errors.Is(err, store.ErrModelAccess):
		plugin.Problem(w, 403, err.Error())
	case errors.Is(err, errProvider):
		plugin.Problem(w, 502, "Radiance could not analyse your preferences")
	default:
		plugin.Internal(w, err)
	}
	return false
}

func (s *service) training(ctx context.Context, account int64) ([]sample, error) {
	var samples []sample
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			WITH owned AS (SELECT id,prompt,title,model,verdict,created_at,kind,path FROM media
			    WHERE account_id=?1 AND deleted_at IS NULL),
			state AS (SELECT verdict_cursor FROM taste_resets WHERE account_id=?1)
			SELECT m.id,m.prompt,m.title,m.model,coalesce(nullif(
			       (SELECT created_at FROM media_verdicts WHERE media_id=m.id ORDER BY id DESC LIMIT 1),0),m.created_at),
			       CASE m.verdict WHEN 'like' THEN 1.0 ELSE -1.0 END AS weight,m.kind,m.path
			  FROM owned m WHERE m.verdict != 'neutral' AND (NOT EXISTS(SELECT 1 FROM state)
			  OR EXISTS(SELECT 1 FROM media_verdicts WHERE media_id=m.id AND id>(SELECT verdict_cursor FROM state)))
			UNION ALL
			SELECT m.id,m.prompt,m.title,m.model,r.created_at,c.weight,m.kind,m.path
			  FROM taste_choices c JOIN taste_ratings r ON r.id=c.rating_id
			  JOIN owned m ON m.id=c.media_id WHERE r.account_id=?1
			ORDER BY 5 DESC, 1 DESC LIMIT 160`, account)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var item sample
			var at int64
			if err := rows.Scan(&item.id, &item.prompt, &item.title, &item.model, &at, &item.weight, &item.kind, &item.path); err != nil {
				return err
			}
			samples = append(samples, item)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		legacy, err := legacySamples(ctx, tx, account)
		samples = append(samples, legacy...)
		return err
	})
	return samples, err
}
