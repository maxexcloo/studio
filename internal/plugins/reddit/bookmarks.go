package reddit

import (
	"cmp"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// likedList holds the liked posts that are in no collection.
const likedList = "Liked"

// bookmark is a liked post, or a subreddit or user followed. List is a post's collection, Liked unless named.
type bookmark struct {
	List    string `json:"list"`
	Kind    string `json:"kind"`
	ID      string `json:"id"`
	SavedAt int64  `json:"savedAt"`
	// Post is the post as it was when saved, so saved posts list without asking Reddit.
	Post *post `json:"post,omitempty"`
}

const maxCollectionName = 80

// maxSavedText is the most of a post's text a bookmark keeps; a longer one is read from Reddit again.
const maxSavedText = 40_000

// saved checks a post the browser sent and rebuilds Studio's URLs for its media.
func (p *post) saved(id string) bool {
	if p.ID != id || p.Title == "" || utf8.RuneCountInString(p.Title) > 300 || !community.MatchString(p.Subreddit) ||
		len(p.Media) > 100 || len(p.Flair) > 300 || (p.Link != "" && outbound(p.Link) == "") {
		return false
	}
	if len(p.Text) > maxSavedText {
		p.Text = ""
	}
	if p.Preview != "" {
		still := thumbPath(p.Preview)
		if still == "" {
			return false
		}
		p.Preview = thumbURL(still)
	}
	for i, m := range p.Media {
		if (m.Kind != "image" && m.Kind != "video") || !validPath(mediaPath, m.Path) {
			return false
		}
		still := m.Path
		if m.Kind == "video" {
			still = cmp.Or(thumbPath(m.Thumbnail), m.Path)
		}
		p.Media[i] = shown(m.Kind, m.Path, still)
		p.Media[i].Width, p.Media[i].Height = m.Width, m.Height
	}
	return true
}

// thumbPath is the Redlib path behind one of Studio's thumbnail URLs, or empty.
func thumbPath(raw string) string {
	link, err := url.Parse(raw)
	if err != nil || !validPath(mediaPath, link.Query().Get("path")) {
		return ""
	}
	return link.Query().Get("path")
}

func (s *service) bookmarks(w http.ResponseWriter, r *http.Request, a store.Account) {
	list := strings.TrimSpace(r.URL.Query().Get("list"))
	if len(list) > maxCollectionName {
		plugin.Problem(w, 400, "That collection name is too long")
		return
	}
	ctx := r.Context()
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		items := []bookmark{}
		err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			rows, err := tx.QueryContext(ctx, `SELECT list,kind,id,saved_at,post FROM reddit_bookmarks
				WHERE account_id=? AND (?='' OR list=?) ORDER BY saved_at DESC,list,kind,id`, a.ID, list, list)
			if err != nil {
				return err
			}
			items, err = store.Collect(rows, func(rows *sql.Rows) (bookmark, error) {
				var b bookmark
				var saved string
				err := rows.Scan(&b.List, &b.Kind, &b.ID, &b.SavedAt, &saved)
				if err == nil && saved != "" {
					err = json.Unmarshal([]byte(saved), &b.Post)
				}
				return b, err
			})
			return err
		})
		// Saved posts and subreddits that are blocked stay stored, unlisted.
		items = slices.DeleteFunc(items, func(b bookmark) bool {
			return (b.Kind == "subreddit" && s.hides(b.ID)) || (b.Post != nil && s.hides(b.Post.Subreddit))
		})
		posts := []post{}
		for _, b := range items {
			if b.Post != nil {
				posts = append(posts, *b.Post)
			}
		}
		if err == nil {
			err = s.markImported(ctx, a, posts)
		}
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
	action, snapshot, prompt := "saved", "", ""
	if r.Method == http.MethodPut && r.ContentLength != 0 {
		var input struct {
			Post *post `json:"post,omitempty"`
			// Prompt is what the post was made from, which teaches Taste.
			Prompt string `json:"prompt,omitempty"`
		}
		if !plugin.Decode(w, r, &input) {
			return
		}
		if input.Post != nil {
			if kind != "post" || !input.Post.saved(id) {
				plugin.Problem(w, 400, "Choose a Reddit post")
				return
			}
			encoded, _ := json.Marshal(input.Post)
			snapshot = string(encoded)
		}
		prompt = input.Prompt
		if prompt == "" && input.Post != nil {
			if input.Post.Metadata != nil && input.Post.Metadata.Prompt != "" {
				prompt = input.Post.Metadata.Prompt
			} else {
				prompt = input.Post.Title
			}
		}
	}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if r.Method == http.MethodDelete {
			action = "removed"
			if kind == "post" && list != "" && list != likedList {
				if _, err := tx.ExecContext(ctx, "UPDATE OR IGNORE reddit_bookmarks SET list=? WHERE account_id=? AND list=? AND kind='post' AND id=?", likedList, a.ID, list, id); err != nil {
					return err
				}
			}
			if _, err := tx.ExecContext(ctx, "DELETE FROM reddit_bookmarks WHERE account_id=? AND (?='' OR list=?) AND kind=? AND id=?", a.ID, list, list, kind, id); err != nil || kind != "post" {
				return err
			}
			// Out of one collection, a post is still liked.
			var kept bool
			if err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM reddit_bookmarks WHERE account_id=? AND kind='post' AND id=?)", a.ID, id).Scan(&kept); err != nil || kept {
				return err
			}
			return plugin.Judge(ctx, tx, s.Services, a.ID, "reddit", kind, id, "", false)
		}
		if list == "" {
			list = likedList
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO reddit_bookmarks VALUES (?,?,?,?,?,?)
			ON CONFLICT DO UPDATE SET post=excluded.post WHERE excluded.post!=''`, a.ID, list, kind, id, time.Now().UnixMilli(), snapshot); err != nil || kind != "post" {
			return err
		}
		return plugin.Judge(ctx, tx, s.Services, a.ID, "reddit", kind, id, prompt, true)
	})
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	s.Publish(a.ID, "bookmark.changed", map[string]string{"action": action, "kind": kind, "id": id, "list": list})
	if kind == "post" && s.Enabled("taste") && s.Taste.Judged != nil {
		s.PublishCore(a.ID, "taste.changed", map[string]string{"action": "asks"})
	}
	w.WriteHeader(204)
}

// renameCollection moves a collection's posts to another name, joining the one that has it.
func (s *service) renameCollection(w http.ResponseWriter, r *http.Request, a store.Account) {
	var input struct {
		Name string `json:"name"`
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	from, to := r.PathValue("name"), strings.TrimSpace(input.Name)
	if strings.EqualFold(from, likedList) || strings.EqualFold(to, likedList) {
		plugin.Problem(w, 400, "Liked cannot be renamed")
		return
	}
	if to == "" || len(to) > maxCollectionName {
		plugin.Problem(w, 400, "Name the collection in up to 80 characters")
		return
	}
	ctx := r.Context()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if from == to {
			return nil
		}
		if _, err := tx.ExecContext(ctx, "UPDATE OR IGNORE reddit_bookmarks SET list=? WHERE account_id=? AND list=? AND kind='post'", to, a.ID, from); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "DELETE FROM reddit_bookmarks WHERE account_id=? AND list=? AND kind='post'", a.ID, from)
		return err
	})
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	s.Publish(a.ID, "bookmark.changed", map[string]string{"action": "renamed", "list": to})
	w.WriteHeader(204)
}

// deleteCollection removes a collection, whose posts stay liked.
func (s *service) deleteCollection(w http.ResponseWriter, r *http.Request, a store.Account) {
	name := r.PathValue("name")
	if strings.EqualFold(name, likedList) {
		plugin.Problem(w, 400, "Liked cannot be deleted")
		return
	}
	ctx := r.Context()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "UPDATE OR IGNORE reddit_bookmarks SET list=? WHERE account_id=? AND list=? AND kind='post'", likedList, a.ID, name); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "DELETE FROM reddit_bookmarks WHERE account_id=? AND list=? AND kind='post'", a.ID, name)
		return err
	})
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	s.Publish(a.ID, "bookmark.changed", map[string]string{"action": "removed", "list": name})
	w.WriteHeader(204)
}
