package civitai

import (
	"database/sql"
	"net/http"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

type bookmark struct {
	Kind    string `json:"kind"`
	ID      int64  `json:"id"`
	SavedAt int64  `json:"savedAt"`
}

func (s *service) bookmarks(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		items := []bookmark{}
		err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			rows, err := tx.QueryContext(ctx, `SELECT kind,id,saved_at FROM civitai_bookmarks
				WHERE account_id=? ORDER BY saved_at DESC,kind,id`, a.ID)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var b bookmark
				if err := rows.Scan(&b.Kind, &b.ID, &b.SavedAt); err != nil {
					return err
				}
				items = append(items, b)
			}
			return rows.Err()
		})
		if err != nil {
			plugin.Internal(w, err)
			return
		}
		plugin.JSON(w, 200, map[string]any{"items": items})
		return
	}
	kind := r.PathValue("kind")
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if (kind != "model" && kind != "media") || err != nil || id < 1 {
		plugin.Problem(w, 400, "Choose a Civitai model or media ID")
		return
	}
	action := "saved"
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		if r.Method == http.MethodDelete {
			action = "removed"
			_, err := tx.ExecContext(ctx, "DELETE FROM civitai_bookmarks WHERE account_id=? AND kind=? AND id=?", a.ID, kind, id)
			return err
		}
		_, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO civitai_bookmarks VALUES (?,?,?,?)", a.ID, kind, id, time.Now().UnixMilli())
		return err
	})
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	s.Publish(a.ID, "bookmark.changed", map[string]any{"action": action, "kind": kind, "id": id})
	w.WriteHeader(204)
}
