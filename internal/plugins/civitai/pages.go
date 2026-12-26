package civitai

import (
	"context"
	"database/sql"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

const maxPages = 100

var pageID = regexp.MustCompile(`^[\w-]{1,64}$`)

// pageParams are the filters each listing the browser opens takes (frontend civitai-options.ts).
var pageParams = map[string][]string{
	"/models": {"baseModels", "period", "query", "rating", "sort", "tag", "types", "username"},
	"/images": {"baseModels", "modelId", "modelVersionId", "period", "postId", "prompt", "rating", "sort", "tag", "tagId", "username"},
	"/videos": {"baseModels", "modelId", "modelVersionId", "period", "postId", "prompt", "rating", "sort", "tag", "tagId", "username"},
}

// savedPage is a saved listing, such as a creator's models or a search, by the browser path it opens.
type savedPage struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Path string `json:"path"`
}

func (p *savedPage) normalise() bool {
	p.Name = strings.TrimSpace(p.Name)
	return pageID.MatchString(p.ID) && p.Name != "" && len(p.Name) <= 80 && pagePath(p.Path)
}

// pagePath reports whether the browser opens the path as a listing; one model or item is a bookmark.
func pagePath(path string) bool {
	u, err := url.Parse(path)
	if err != nil || len(path) > 2000 || u.Scheme != "" || u.Host != "" || u.Fragment != "" || !strings.HasPrefix(path, "/") {
		return false
	}
	allowed, ok := pageParams[u.Path]
	query, err := url.ParseQuery(u.RawQuery)
	if !ok || err != nil {
		return false
	}
	for key, values := range query {
		if !slices.Contains(allowed, key) {
			return false
		}
		for _, value := range values {
			if value == "" || (key == "rating" && !slices.Contains([]string{"1", "2", "4", "8", "16"}, value)) ||
				(key == "types" && modelTypes[value] == "") || ((key == "modelId" || key == "modelVersionId" || key == "postId" || key == "tagId") && !positiveID(value)) {
				return false
			}
		}
	}
	// Media tags filter by ID; the name only labels it.
	return u.Path == "/models" || !query.Has("tag") || query.Has("tagId")
}

func positiveID(value string) bool {
	id, err := strconv.ParseInt(value, 10, 64)
	return err == nil && id > 0
}

type pageList struct {
	Items []savedPage `json:"items"`
}

func (s *service) listPages(ctx context.Context, a store.Account, _ plugin.None) (pageList, error) {
	var list pageList
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id,name,path FROM civitai_pages
			WHERE account_id=? ORDER BY name COLLATE NOCASE,id`, a.ID)
		if err != nil {
			return err
		}
		list.Items, err = store.Collect(rows, func(rows *sql.Rows) (savedPage, error) {
			var p savedPage
			err := rows.Scan(&p.ID, &p.Name, &p.Path)
			return p, err
		})
		return err
	})
	return list, err
}

type pageRef struct {
	ID string `json:"-" path:"id"`
}

type pageForm struct {
	pageRef
	Name string `json:"name"`
	Path string `json:"path"`
}

// savePage saves a page or renames or moves a saved one.
func (s *service) savePage(ctx context.Context, a store.Account, in pageForm) (pageList, error) {
	p := savedPage{ID: in.ID, Name: in.Name, Path: in.Path}
	if !p.normalise() {
		return pageList{}, plugin.ToolError{Message: "Name the page and choose a Civitai listing"}
	}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var others int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM civitai_pages WHERE account_id=? AND id<>?", a.ID, p.ID).Scan(&others); err != nil {
			return err
		}
		if others >= maxPages {
			return plugin.InputError("Keep at most 100 pages")
		}
		return putPage(ctx, tx, a.ID, p)
	})
	if err != nil {
		return pageList{}, err
	}
	s.Publish(a.ID, "pages.changed", map[string]string{"action": "saved", "id": p.ID})
	return s.listPages(ctx, a, plugin.None{})
}

func putPage(ctx context.Context, tx *sql.Tx, account int64, p savedPage) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO civitai_pages VALUES (?,?,?,?,?) ON CONFLICT(account_id,id)
		DO UPDATE SET name=excluded.name,path=excluded.path,updated_at=excluded.updated_at`,
		account, p.ID, p.Name, p.Path, time.Now().UnixMilli())
	return err
}

func (s *service) deletePage(ctx context.Context, a store.Account, in pageRef) (plugin.None, error) {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM civitai_pages WHERE account_id=? AND id=?", a.ID, in.ID)
		return err
	})
	if err == nil {
		s.Publish(a.ID, "pages.changed", map[string]string{"action": "deleted", "id": in.ID})
	}
	return plugin.None{}, err
}
