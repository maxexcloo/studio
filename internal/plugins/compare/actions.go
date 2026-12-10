package compare

import (
	"database/sql"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func (s *service) edit(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "id", "comparison")
	if !ok {
		return
	}
	var input struct {
		Title *string `json:"title"`
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	if input.Title != nil {
		*input.Title = strings.TrimSpace(*input.Title)
	}
	if input.Title == nil || *input.Title == "" || utf8.RuneCountInString(*input.Title) > 200 {
		plugin.Problem(w, http.StatusBadRequest, errInput.Error())
		return
	}
	ctx := r.Context()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `UPDATE comparisons SET title=?
			WHERE account_id=? AND id=? AND archived_at IS NULL RETURNING id`, *input.Title, a.ID, id).Scan(&id)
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
	var liked *store.Media
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if input.MediaID != nil {
			var present bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM comparisons c
				JOIN comparison_variants v ON v.comparison_id=c.id LEFT JOIN jobs j ON j.id=v.job_id
				JOIN json_each(`+variantMedia+`) ids JOIN media m ON m.id=ids.value
				WHERE c.id=?1 AND c.account_id=?2 AND c.archived_at IS NULL AND m.id=?3 AND m.account_id=?2
				AND m.deleted_at IS NULL AND NOT m.hidden)`, id, a.ID, *input.MediaID).Scan(&present); err != nil {
				return err
			}
			if !present {
				return sql.ErrNoRows
			}
			like := "like"
			item, err := store.SetVerdict(ctx, tx, a.ID, *input.MediaID, &like)
			if err != nil {
				return err
			}
			liked = &item
		}
		res, err := tx.ExecContext(ctx, "UPDATE comparisons SET winner_id=? WHERE id=? AND account_id=? AND archived_at IS NULL", input.MediaID, id, a.ID)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return sql.ErrNoRows
		}
		return nil
	})
	if respond(w, err) {
		s.changed(a.ID, id, "winner")
		if liked != nil {
			s.PublishCore(a.ID, "media.verdict", *liked)
		}
		w.WriteHeader(http.StatusNoContent)
	}
}
