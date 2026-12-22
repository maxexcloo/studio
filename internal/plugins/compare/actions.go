package compare

import (
	"database/sql"
	"net/http"
	"slices"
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
	if plugin.Respond(w, err, notFound) {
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
	if plugin.Respond(w, err, notFound) {
		s.changed(a.ID, id, action)
		w.WriteHeader(http.StatusNoContent)
	}
}

// pick makes one of a comparison's results its winner, in place of any earlier pick: it likes the
// winner and takes the like from the other results, so Taste learns as from any like. Without a
// result it clears the pick, taking the like from the winner.
func (s *service) pick(w http.ResponseWriter, r *http.Request, a store.Account) {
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
	ctx := r.Context()
	var changed []store.Media
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var winner sql.NullInt64
		if err := tx.QueryRowContext(ctx, "SELECT winner_id FROM comparisons WHERE account_id=? AND id=? AND archived_at IS NULL", a.ID, id).Scan(&winner); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT m.id,m.verdict FROM comparisons c JOIN comparison_variants v ON v.comparison_id=c.id
			LEFT JOIN jobs j ON j.id=v.job_id JOIN json_each(`+variantMedia+`) ids JOIN media m ON m.id=ids.value
			WHERE c.id=? AND NOT m.hidden AND m.deleted_at IS NULL`, id)
		if err != nil {
			return err
		}
		results, err := store.Collect(rows, func(rows *sql.Rows) (store.Media, error) {
			var m store.Media
			return m, rows.Scan(&m.ID, &m.Verdict)
		})
		if err != nil {
			return err
		}
		var picked any
		if input.MediaID != nil {
			if !slices.ContainsFunc(results, func(m store.Media) bool { return m.ID == *input.MediaID }) {
				return sql.ErrNoRows
			}
			picked = time.Now().UnixMilli()
		}
		for _, m := range results {
			next := "neutral"
			if input.MediaID != nil && m.ID == *input.MediaID {
				next = "star"
			} else if m.Verdict != "star" || input.MediaID == nil && m.ID != winner.Int64 {
				continue
			}
			if m.Verdict == next {
				continue
			}
			m, err := store.SetVerdict(ctx, tx, a.ID, m.ID, &next)
			if err != nil {
				return err
			}
			changed = append(changed, m)
		}
		_, err = tx.ExecContext(ctx, "UPDATE comparisons SET winner_id=?,picked_at=? WHERE id=?", input.MediaID, picked, id)
		return err
	})
	if plugin.Respond(w, err, notFound) {
		for _, m := range changed {
			_ = s.PublishCore(a.ID, "media.verdict", m)
		}
		s.changed(a.ID, id, "picked")
		w.WriteHeader(http.StatusNoContent)
	}
}
