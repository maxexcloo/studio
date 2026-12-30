package saves

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/browse"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

const (
	MaxLists    = 100
	maxListName = 80
	maxNote     = 2000

	listNotFound = "List not found"
)

// Bookmark is a saved model, image or video, with the account's note on it and the lists it is in.
type Bookmark struct {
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

type bookmarkPage struct {
	Items []Bookmark     `json:"items"`
	Lists []bookmarkList `json:"lists"`
}

// Bookmarks lists everything the account saved, newest first, beside its lists, A–Z.
func (s *Service) Bookmarks(ctx context.Context, a accounts.Account, _ plugin.None) (bookmarkPage, error) {
	var page bookmarkPage
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT kind,id,saved_at,note,(SELECT json_group_array(l.list_id) FROM civitai_list_items l
				WHERE l.account_id=b.account_id AND l.kind=b.kind AND l.id=b.id)
			FROM civitai_bookmarks b WHERE account_id=? ORDER BY saved_at DESC,kind,id`, a.ID)
		if err != nil {
			return err
		}
		page.Items, err = database.Collect(rows, func(rows *sql.Rows) (Bookmark, error) {
			var b Bookmark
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
		page.Lists, err = database.Collect(rows, func(rows *sql.Rows) (bookmarkList, error) {
			var l bookmarkList
			err := rows.Scan(&l.ID, &l.Name)
			return l, err
		})
		return err
	})
	return page, err
}

// BookmarkEdit saves an item. A note or lists given replace what it had; left out, they stay.
type BookmarkEdit struct {
	Kind  string   `json:"kind"`
	ID    int64    `json:"id"`
	Note  *string  `json:"note,omitempty"`
	Lists *[]int64 `json:"lists,omitempty"`
	// Prompt is what an image or video was made from, which teaches Taste once it is saved.
	Prompt string `json:"prompt,omitempty"`
	// Media is the image or video as the screen shows it; left out, Civitai is asked.
	Media *SavedMedia `json:"media,omitempty"`
}

type BookmarkChange struct {
	Items  []BookmarkEdit `json:"items"`
	Remove bool           `json:"remove,omitempty"`
	Add    int64          `json:"add,omitempty"`
	From   int64          `json:"from,omitempty"`
}

// ChangeBookmarks saves or removes items together, and adds them to one list or takes them out of
// another; both at once moves them.
func (s *Service) ChangeBookmarks(ctx context.Context, a accounts.Account, input BookmarkChange) (plugin.None, error) {
	if len(input.Items) > browse.MaxIDs {
		return plugin.None{}, plugin.ToolError{Message: "Change at most 200 bookmarks at a time"}
	}
	for i, item := range input.Items {
		if (item.Kind != "model" && item.Kind != "media") || item.ID < 1 || (item.Note != nil && len(*item.Note) > maxNote) {
			return plugin.None{}, plugin.ToolError{Message: "Choose Civitai models or media, with notes up to 2,000 characters"}
		}
		if input.Items[i].Media = item.Media.tidy(); item.Kind != "media" {
			input.Items[i].Media = nil
		}
	}
	mediaChanged := false
	var liked []BookmarkEdit
	var unliked []plugin.Save
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		now := time.Now().UnixMilli()
		liked, unliked = nil, nil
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
					unliked = append(unliked, plugin.Save{Key: strconv.FormatInt(item.ID, 10)})
				}
				continue
			}
			if item.Kind == "media" {
				if err := plugin.Judge(ctx, tx, s.Services, a.ID, "civitai", item.Kind, strconv.FormatInt(item.ID, 10), item.Prompt, true); err != nil {
					return err
				}
			}
			// A batch keeps its order, the first the newest.
			added, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO civitai_bookmarks(account_id,kind,id,saved_at) VALUES (?,?,?,?)`,
				a.ID, item.Kind, item.ID, now-int64(i))
			if err != nil {
				return err
			}
			if n, _ := added.RowsAffected(); n > 0 && item.Kind == "media" {
				liked = append(liked, item)
			}
			if err := keepMedia(ctx, tx, a.ID, item.ID, item.Media); err != nil {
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
	if err != nil {
		return plugin.None{}, plugin.Missing(err, listNotFound)
	}
	BookmarksChanged.Publish(s.Publish, a.ID, struct{}{})
	if mediaChanged && s.On("taste") {
		plugin.TasteChanged.Publish(s.Publish, a.ID, plugin.TasteChange{Action: "asks"})
	}
	if len(unliked) > 0 {
		plugin.SavesChanged.Publish(s.Publish, a.ID, plugin.Saves{Site: "civitai", Items: unliked, Removed: true})
	}
	s.shareLiked(ctx, a, liked)
	return plugin.None{}, nil
}

// addToList adds a saved item to one of the account's own lists.
func addToList(ctx context.Context, tx *sql.Tx, account, list int64, item BookmarkEdit) error {
	if err := OwnList(ctx, tx, account, list); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO civitai_list_items VALUES (?,?,?,?)", list, account, item.Kind, item.ID)
	return err
}

func OwnList(ctx context.Context, tx *sql.Tx, account, list int64) error {
	return tx.QueryRowContext(ctx, "SELECT id FROM civitai_lists WHERE id=? AND account_id=?", list, account).Scan(&list)
}

type ListRef struct {
	ID int64 `json:"-" path:"id" label:"list"`
}

type ListForm struct {
	Name string `json:"name"`
}

type ListRename struct {
	ListRef
	ListForm
}

func (s *Service) CreateList(ctx context.Context, a accounts.Account, in ListForm) (bookmarkList, error) {
	return s.saveList(ctx, a, bookmarkList{Name: in.Name})
}

func (s *Service) RenameList(ctx context.Context, a accounts.Account, in ListRename) (bookmarkList, error) {
	if err := browse.CheckID(in.ID, "list"); err != nil {
		return bookmarkList{}, err
	}
	return s.saveList(ctx, a, bookmarkList{ID: in.ID, Name: in.Name})
}

// saveList makes a list, or with an ID renames one.
func (s *Service) saveList(ctx context.Context, a accounts.Account, list bookmarkList) (bookmarkList, error) {
	list.Name = strings.TrimSpace(list.Name)
	if list.Name == "" || len(list.Name) > maxListName {
		return list, plugin.ToolError{Message: "Name the list in up to 80 characters"}
	}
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
			if err := OwnList(ctx, tx, a.ID, list.ID); err != nil {
				return err
			}
			_, err := tx.ExecContext(ctx, "UPDATE civitai_lists SET name=? WHERE id=?", list.Name, list.ID)
			return err
		}
		if count >= MaxLists {
			return plugin.InputError("Keep at most 100 lists")
		}
		return tx.QueryRowContext(ctx, "INSERT INTO civitai_lists(account_id,name) VALUES (?,?) RETURNING id", a.ID, list.Name).Scan(&list.ID)
	})
	if err == nil {
		BookmarksChanged.Publish(s.Publish, a.ID, struct{}{})
	}
	return list, plugin.Missing(err, listNotFound)
}

// DeleteList removes a list; what was in it stays saved.
func (s *Service) DeleteList(ctx context.Context, a accounts.Account, in ListRef) (plugin.None, error) {
	if err := browse.CheckID(in.ID, "list"); err != nil {
		return plugin.None{}, err
	}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if err := OwnList(ctx, tx, a.ID, in.ID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "DELETE FROM civitai_lists WHERE id=?", in.ID)
		return err
	})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return plugin.None{}, err
	}
	BookmarksChanged.Publish(s.Publish, a.ID, struct{}{})
	return plugin.None{}, nil
}

var (
	BookmarksChanged = events.Of[struct{}]("civitai.bookmark.changed")
)
