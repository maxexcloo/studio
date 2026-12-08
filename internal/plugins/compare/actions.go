package compare

import (
	"database/sql"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/store"
)

func validRating(rating string) bool {
	return rating == "like" || rating == "dislike" || rating == "neutral"
}

func (s *service) edit(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "id", "comparison")
	if !ok {
		return
	}
	var input struct {
		Title  *string `json:"title,omitempty"`
		Rating *string `json:"rating,omitempty"`
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	if input.Title != nil {
		*input.Title = strings.TrimSpace(*input.Title)
	}
	if (input.Title == nil && input.Rating == nil) ||
		(input.Title != nil && (*input.Title == "" || utf8.RuneCountInString(*input.Title) > 200)) ||
		(input.Rating != nil && !validRating(*input.Rating)) {
		plugin.Problem(w, http.StatusBadRequest, errInput.Error())
		return
	}
	ctx := r.Context()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `UPDATE comparisons SET title=coalesce(?,title),rating=coalesce(?,rating)
			WHERE account_id=? AND id=? AND archived_at IS NULL RETURNING id`, input.Title, input.Rating, a.ID, id).Scan(&id)
	})
	if respond(w, err) {
		s.changed(a.ID, id, "edited")
		w.WriteHeader(http.StatusNoContent)
	}
}

func (s *service) archive(w http.ResponseWriter, r *http.Request, a store.Account) {
	s.setArchive(w, r, a, true)
}

func (s *service) restore(w http.ResponseWriter, r *http.Request, a store.Account) {
	s.setArchive(w, r, a, false)
}

func (s *service) setArchive(w http.ResponseWriter, r *http.Request, a store.Account, archive bool) {
	id, ok := plugin.PathID(w, r, "id", "comparison")
	if !ok {
		return
	}
	ctx := r.Context()
	action := "restored"
	var stamp *int64
	if archive {
		now := time.Now().UnixMilli()
		stamp, action = &now, "archived"
	}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `UPDATE comparisons SET archived_at=?
			WHERE account_id=? AND id=? AND (archived_at IS NULL)=? RETURNING id`, stamp, a.ID, id, archive).Scan(&id)
	})
	if respond(w, err) {
		s.changed(a.ID, id, action)
		w.WriteHeader(http.StatusNoContent)
	}
}

func (s *service) winner(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "id", "comparison")
	if !ok {
		return
	}
	var input struct {
		MediaID *int64 `json:"mediaId"`
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	if input.MediaID != nil && *input.MediaID <= 0 {
		plugin.Problem(w, http.StatusBadRequest, "Choose media from the comparison")
		return
	}
	ctx := r.Context()
	var previous, rating *int64
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT taste_rating_id FROM comparisons
			WHERE account_id=? AND id=? AND archived_at IS NULL`, a.ID, id).Scan(&previous); err != nil {
			return err
		}
		var weights map[int64]float64
		if input.MediaID != nil {
			weights = map[int64]float64{}
			rows, err := tx.QueryContext(ctx, `SELECT m.id FROM comparison_variants v LEFT JOIN jobs j ON j.id=v.job_id
				JOIN json_each(`+variantMedia+`) ids JOIN media m ON m.id=ids.value
				WHERE v.comparison_id=? AND m.account_id=? AND m.deleted_at IS NULL AND NOT m.hidden`, id, a.ID)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var mediaID int64
				if err := rows.Scan(&mediaID); err != nil {
					return err
				}
				weights[mediaID] = -1
			}
			if err := rows.Err(); err != nil {
				return err
			}
			if _, present := weights[*input.MediaID]; !present {
				return sql.ErrNoRows
			}
			weights[*input.MediaID] = 1
		}
		if previous != nil {
			if _, err := tx.ExecContext(ctx, "DELETE FROM taste_ratings WHERE id=? AND account_id=?", *previous, a.ID); err != nil {
				return err
			}
		}
		if input.MediaID != nil && s.Enabled("taste") {
			value, err := taste.RecordDream(ctx, tx, a.ID, weights)
			if err != nil {
				return err
			}
			rating = &value
		}
		_, err := tx.ExecContext(ctx, `UPDATE comparisons SET winner_id=?,taste_rating_id=? WHERE id=?`, input.MediaID, rating, id)
		return err
	})
	if respond(w, err) {
		s.changed(a.ID, id, "winner")
		if rating != nil {
			s.PublishCore(a.ID, "taste.changed", map[string]any{"action": "rated", "ratingId": *rating})
		} else if previous != nil {
			s.PublishCore(a.ID, "taste.changed", map[string]any{"action": "undone", "ratingId": *previous})
		}
		w.WriteHeader(http.StatusNoContent)
	}
}
