package civitai

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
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

func (s *service) listPages(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	items := []savedPage{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id,name,path FROM civitai_pages
			WHERE account_id=? ORDER BY name COLLATE NOCASE,id`, a.ID)
		if err != nil {
			return err
		}
		items, err = store.Collect(rows, func(rows *sql.Rows) (savedPage, error) {
			var p savedPage
			err := rows.Scan(&p.ID, &p.Name, &p.Path)
			return p, err
		})
		return err
	})
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	plugin.JSON(w, 200, map[string]any{"items": items})
}

var errTooManyPages = errors.New("Too many pages")

// savePage saves a page or renames or moves a saved one.
func (s *service) savePage(w http.ResponseWriter, r *http.Request, a store.Account) {
	var input struct {
		Name string `json:"name"`
		Path string `json:"path"`
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	p := savedPage{ID: r.PathValue("id"), Name: input.Name, Path: input.Path}
	if !p.normalise() {
		plugin.Problem(w, 400, "Name the page and choose a Civitai listing")
		return
	}
	ctx := r.Context()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var others int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM civitai_pages WHERE account_id=? AND id<>?", a.ID, p.ID).Scan(&others); err != nil {
			return err
		}
		if others >= maxPages {
			return errTooManyPages
		}
		return putPage(ctx, tx, a.ID, p)
	})
	if errors.Is(err, errTooManyPages) {
		plugin.Problem(w, 400, "Keep at most 100 pages")
		return
	}
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	s.Publish(a.ID, "pages.changed", map[string]string{"action": "saved", "id": p.ID})
	s.listPages(w, r, a)
}

func putPage(ctx context.Context, tx *sql.Tx, account int64, p savedPage) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO civitai_pages VALUES (?,?,?,?,?) ON CONFLICT(account_id,id)
		DO UPDATE SET name=excluded.name,path=excluded.path,updated_at=excluded.updated_at`,
		account, p.ID, p.Name, p.Path, time.Now().UnixMilli())
	return err
}

func (s *service) deletePage(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM civitai_pages WHERE account_id=? AND id=?", a.ID, r.PathValue("id"))
		return err
	})
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	s.Publish(a.ID, "pages.changed", map[string]string{"action": "deleted", "id": r.PathValue("id")})
	w.WriteHeader(204)
}
