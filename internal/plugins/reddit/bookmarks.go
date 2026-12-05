package reddit

import (
	"database/sql"
	"net/http"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

type bookmark struct {
	List    string `json:"list"`
	Kind    string `json:"kind"`
	ID      string `json:"id"`
	SavedAt int64  `json:"savedAt"`
}

func (s *service) bookmarks(w http.ResponseWriter, r *http.Request, a store.Account) {
	list := strings.TrimSpace(r.URL.Query().Get("list"))
	if len(list) > 80 {
		plugin.Problem(w, 400, "Bookmark list name is too long")
		return
	}
	ctx := r.Context()
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		items := []bookmark{}
		err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			rows, err := tx.QueryContext(ctx, `SELECT list,kind,id,saved_at FROM reddit_bookmarks
				WHERE account_id=? AND (?='' OR list=?) ORDER BY list,saved_at DESC,kind,id`, a.ID, list, list)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var b bookmark
				if err := rows.Scan(&b.List, &b.Kind, &b.ID, &b.SavedAt); err != nil {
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
	kind, id := r.PathValue("kind"), strings.ToLower(r.PathValue("id"))
	if (kind == "post" && !postID.MatchString(id)) ||
		((kind == "user" || kind == "subreddit") && !community.MatchString(id)) ||
		(kind != "post" && kind != "user" && kind != "subreddit") {
		plugin.Problem(w, 400, "Choose a Reddit post, user or subreddit")
		return
	}
	if list == "" {
		list = "Saved"
	}
	action := "saved"
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if r.Method == http.MethodDelete {
			action = "removed"
			_, err := tx.ExecContext(ctx, "DELETE FROM reddit_bookmarks WHERE account_id=? AND list=? AND kind=? AND id=?", a.ID, list, kind, id)
			return err
		}
		_, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO reddit_bookmarks VALUES (?,?,?,?,?)", a.ID, list, kind, id, time.Now().UnixMilli())
		return err
	})
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	s.Publish(a.ID, "bookmark.changed", map[string]string{"action": action, "kind": kind, "id": id, "list": list})
	w.WriteHeader(204)
}
