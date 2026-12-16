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
