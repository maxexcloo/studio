package civitai

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

const (
	maxLists    = 100
	maxListName = 80
	maxNote     = 2000
)

// bookmark is a saved model, image or video, with the account's note on it and the lists it is in.
type bookmark struct {
	Kind    string  `json:"kind"`
	ID      int64   `json:"id"`
	SavedAt int64   `json:"savedAt"`
	Note    string  `json:"note,omitempty"`
	Lists   []int64 `json:"lists"`
}

type bookmarkList struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

// bookmarks lists everything the account saved, newest first, beside its lists, A–Z.
func (s *service) bookmarks(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	items, lists := []bookmark{}, []bookmarkList{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT kind,id,saved_at,note,(SELECT json_group_array(l.list_id) FROM civitai_list_items l
				WHERE l.account_id=b.account_id AND l.kind=b.kind AND l.id=b.id)
			FROM civitai_bookmarks b WHERE account_id=? ORDER BY saved_at DESC,kind,id`, a.ID)
		if err != nil {
			return err
		}
		items, err = store.Collect(rows, func(rows *sql.Rows) (bookmark, error) {
			var b bookmark
			var lists string
			if err := rows.Scan(&b.Kind, &b.ID, &b.SavedAt, &b.Note, &lists); err != nil {
				return b, err
			}
			return b, json.Unmarshal([]byte(lists), &b.Lists)
		})
		if err != nil {
			return err
		}
		rows, err = tx.QueryContext(ctx, "SELECT id,name FROM civitai_lists WHERE account_id=? ORDER BY name,id", a.ID)
		if err != nil {
			return err
		}
		lists, err = store.Collect(rows, func(rows *sql.Rows) (bookmarkList, error) {
			var l bookmarkList
			err := rows.Scan(&l.ID, &l.Name)
			return l, err
		})
		return err
	})
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	plugin.JSON(w, 200, map[string]any{"items": items, "lists": lists})
}

// bookmarkEdit saves an item. A note or lists given replace what it had; left out, they stay.
type bookmarkEdit struct {
	Kind  string   `json:"kind"`
	ID    int64    `json:"id"`
	Note  *string  `json:"note,omitempty"`
	Lists *[]int64 `json:"lists,omitempty"`
	// Prompt is what an image or video was made from, which teaches Taste once it is saved.
	Prompt string `json:"prompt,omitempty"`
}

// changeBookmarks saves or removes items together, and adds them to one list or takes them out of
// another; both at once moves them.
func (s *service) changeBookmarks(w http.ResponseWriter, r *http.Request, a store.Account) {
	var input struct {
		Items  []bookmarkEdit `json:"items"`
		Remove bool           `json:"remove,omitempty"`
		Add    int64          `json:"add,omitempty"`
		From   int64          `json:"from,omitempty"`
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	if len(input.Items) > maxIDs {
		plugin.Problem(w, 400, "Change at most 200 bookmarks at a time")
		return
	}
	for _, item := range input.Items {
		if (item.Kind != "model" && item.Kind != "media") || item.ID < 1 || (item.Note != nil && len(*item.Note) > maxNote) {
			plugin.Problem(w, 400, "Choose Civitai models or media, with notes up to 2,000 characters")
			return
		}
	}
	ctx := r.Context()
	mediaChanged := false
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		now := time.Now().UnixMilli()
		for i, item := range input.Items {
			if item.Kind == "media" {
				mediaChanged = true
			}
			if input.Remove {
				if _, err := tx.ExecContext(ctx, "DELETE FROM civitai_bookmarks WHERE account_id=? AND kind=? AND id=?", a.ID, item.Kind, item.ID); err != nil {
					return err
				}
				if item.Kind == "media" {
					if err := plugin.Judge(ctx, tx, s.Services, a.ID, "civitai", item.Kind, strconv.FormatInt(item.ID, 10), "", false); err != nil {
						return err
					}
				}
				continue
			}
			if item.Kind == "media" {
				if err := plugin.Judge(ctx, tx, s.Services, a.ID, "civitai", item.Kind, strconv.FormatInt(item.ID, 10), item.Prompt, true); err != nil {
					return err
				}
			}
			// A batch keeps its order, the first the newest.
			if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO civitai_bookmarks(account_id,kind,id,saved_at) VALUES (?,?,?,?)`,
				a.ID, item.Kind, item.ID, now-int64(i)); err != nil {
				return err
			}
			if item.Note != nil {
				if _, err := tx.ExecContext(ctx, "UPDATE civitai_bookmarks SET note=? WHERE account_id=? AND kind=? AND id=?",
					strings.TrimSpace(*item.Note), a.ID, item.Kind, item.ID); err != nil {
					return err
				}
			}
			if item.Lists != nil {
				if _, err := tx.ExecContext(ctx, "DELETE FROM civitai_list_items WHERE account_id=? AND kind=? AND id=?", a.ID, item.Kind, item.ID); err != nil {
					return err
				}
				for _, list := range *item.Lists {
					if err := addToList(ctx, tx, a.ID, list, item); err != nil {
						return err
					}
				}
			}
			if input.From > 0 {
				if _, err := tx.ExecContext(ctx, "DELETE FROM civitai_list_items WHERE list_id=? AND account_id=? AND kind=? AND id=?",
					input.From, a.ID, item.Kind, item.ID); err != nil {
					return err
				}
			}
			if input.Add > 0 {
				if err := addToList(ctx, tx, a.ID, input.Add, item); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if !plugin.Respond(w, err, "List not found") {
		return
	}
	s.Publish(a.ID, "bookmark.changed", struct{}{})
	if mediaChanged && s.Enabled("taste") && s.Taste.Judged != nil {
		s.PublishCore(a.ID, "taste.changed", map[string]string{"action": "asks"})
	}
	w.WriteHeader(204)
}

// addToList adds a saved item to one of the account's own lists.
func addToList(ctx context.Context, tx *sql.Tx, account, list int64, item bookmarkEdit) error {
	if err := ownList(ctx, tx, account, list); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO civitai_list_items VALUES (?,?,?,?)", list, account, item.Kind, item.ID)
	return err
}

func ownList(ctx context.Context, tx *sql.Tx, account, list int64) error {
	return tx.QueryRowContext(ctx, "SELECT id FROM civitai_lists WHERE id=? AND account_id=?", list, account).Scan(&list)
}

// saveList makes a list, or with an ID in its path renames one.
func (s *service) saveList(w http.ResponseWriter, r *http.Request, a store.Account) {
	var input struct {
		Name string `json:"name"`
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	list := bookmarkList{Name: strings.TrimSpace(input.Name)}
	if list.Name == "" || len(list.Name) > maxListName {
		plugin.Problem(w, 400, "Name the list in up to 80 characters")
		return
	}
	if r.PathValue("id") != "" {
		id, ok := plugin.PathID(w, r, "id", "list")
		if !ok {
			return
		}
		list.ID = id
	}
	ctx := r.Context()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var taken, count int
		if err := tx.QueryRowContext(ctx, "SELECT count(*),coalesce(sum(name=? AND id<>?),0) FROM civitai_lists WHERE account_id=?",
			list.Name, list.ID, a.ID).Scan(&count, &taken); err != nil {
			return err
		}
		if taken > 0 {
			return plugin.ConflictError("You already have a list with that name")
		}
		if list.ID > 0 {
			if err := ownList(ctx, tx, a.ID, list.ID); err != nil {
				return err
			}
			_, err := tx.ExecContext(ctx, "UPDATE civitai_lists SET name=? WHERE id=?", list.Name, list.ID)
			return err
		}
		if count >= maxLists {
			return plugin.InputError("Keep at most 100 lists")
		}
		return tx.QueryRowContext(ctx, "INSERT INTO civitai_lists(account_id,name) VALUES (?,?) RETURNING id", a.ID, list.Name).Scan(&list.ID)
	})
	if !plugin.Respond(w, err, "List not found") {
		return
	}
	s.Publish(a.ID, "bookmark.changed", struct{}{})
	plugin.JSON(w, 200, list)
}

// deleteList removes a list; what was in it stays saved.
func (s *service) deleteList(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "id", "list")
	if !ok {
		return
	}
	ctx := r.Context()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if err := ownList(ctx, tx, a.ID, id); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "DELETE FROM civitai_lists WHERE id=?", id)
		return err
	})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		plugin.Internal(w, err)
		return
	}
	s.Publish(a.ID, "bookmark.changed", struct{}{})
	w.WriteHeader(204)
}
