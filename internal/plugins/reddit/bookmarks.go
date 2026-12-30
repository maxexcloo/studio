package reddit

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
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
		p.Media[i].Caption = clampText(strings.TrimSpace(m.Caption), items.MaxNotes)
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

// place is a post, or a subreddit or user, and the collection it is saved to or leaves.
type place struct {
	Kind string `json:"-" path:"kind"`
	ID   string `json:"-" path:"id"`
	List string `json:"-" query:"list"`
}

const badList = "That collection name is too long"

func (p *place) normalise() error {
	p.List, p.ID = strings.TrimSpace(p.List), strings.ToLower(p.ID)
	if len(p.List) > maxCollectionName {
		return plugin.ToolError{Message: badList}
	}
	if (p.Kind == "post" && !postID.MatchString(p.ID)) ||
		((p.Kind == "user" || p.Kind == "subreddit") && !community.MatchString(p.ID)) ||
		(p.Kind != "post" && p.Kind != "user" && p.Kind != "subreddit") {
		return plugin.ToolError{Message: "Choose a Reddit post, user or subreddit"}
	}
	return nil
}

type bookmarkQuery struct {
	List string `json:"-" query:"list"`
}

type bookmarkPage struct {
	Items []bookmark `json:"items"`
}

func (s *service) bookmarks(ctx context.Context, a accounts.Account, in bookmarkQuery) (bookmarkPage, error) {
	list := strings.TrimSpace(in.List)
	if len(list) > maxCollectionName {
		return bookmarkPage{}, plugin.ToolError{Message: badList}
	}
	var items []bookmark
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT list,kind,id,saved_at,post FROM reddit_bookmarks
			WHERE account_id=? AND (?='' OR list=?) ORDER BY saved_at DESC,list,kind,id`, a.ID, list, list)
		if err != nil {
			return err
		}
		items, err = database.Collect(rows, func(rows *sql.Rows) (bookmark, error) {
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
	if err != nil {
		return bookmarkPage{}, err
	}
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
	return bookmarkPage{items}, s.markImported(ctx, a, posts)
}

type saveForm struct {
	place
	Post *post `json:"post,omitempty"`
	// Prompt is what the post was made from, which teaches Taste.
	Prompt string `json:"prompt,omitempty"`
}

// saveRoute serves save, whose body may be left out.
func (s *service) saveRoute(w http.ResponseWriter, r *http.Request, a accounts.Account) {
	var in saveForm
	if r.ContentLength != 0 && !plugin.Decode(w, r, &in) {
		return
	}
	in.place = place{r.PathValue("kind"), r.PathValue("id"), r.URL.Query().Get("list")}
	if _, err := s.save(r.Context(), a, in); plugin.Respond(w, err, "") {
		w.WriteHeader(204)
	}
}

// save likes a post or follows a subreddit or user.
func (s *service) save(ctx context.Context, a accounts.Account, in saveForm) (plugin.None, error) {
	if err := in.normalise(); err != nil {
		return plugin.None{}, err
	}
	snapshot := ""
	if in.Post != nil {
		if in.Kind != "post" || !in.Post.saved(in.ID) {
			return plugin.None{}, plugin.ToolError{Message: "Choose a Reddit post"}
		}
		encoded, _ := json.Marshal(in.Post)
		snapshot = string(encoded)
		if in.Prompt == "" {
			in.Prompt = in.Post.Title
			if in.Post.Metadata != nil && in.Post.Metadata.Prompt != "" {
				in.Prompt = in.Post.Metadata.Prompt
			}
		}
	}
	in.List = cmp.Or(in.List, likedList)
	liked := false
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		// A post already in another collection is no new like.
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM reddit_bookmarks WHERE account_id=? AND kind=? AND id=?)", a.ID, in.Kind, in.ID).Scan(&liked); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO reddit_bookmarks VALUES (?,?,?,?,?,?)
			ON CONFLICT DO UPDATE SET post=excluded.post WHERE excluded.post!=''`, a.ID, in.List, in.Kind, in.ID, time.Now().UnixMilli(), snapshot); err != nil || in.Kind != "post" {
			return err
		}
		return plugin.Judge(ctx, tx, s.Services, a.ID, "reddit", in.Kind, in.ID, in.Prompt, true)
	})
	if err == nil {
		s.bookmarked(a.ID, "saved", in.place)
		if !liked {
			s.shareLiked(a.ID, in.Post)
		}
	}
	return plugin.None{}, err
}

// unsave unlikes a post or unfollows a subreddit or user; a post leaving one collection stays liked.
func (s *service) unsave(ctx context.Context, a accounts.Account, in place) (plugin.None, error) {
	if err := in.normalise(); err != nil {
		return plugin.None{}, err
	}
	var kept bool
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if in.Kind == "post" && in.List != "" && in.List != likedList {
			if _, err := tx.ExecContext(ctx, "UPDATE OR IGNORE reddit_bookmarks SET list=? WHERE account_id=? AND list=? AND kind='post' AND id=?", likedList, a.ID, in.List, in.ID); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM reddit_bookmarks WHERE account_id=? AND (?='' OR list=?) AND kind=? AND id=?", a.ID, in.List, in.List, in.Kind, in.ID); err != nil || in.Kind != "post" {
			return err
		}
		// Out of one collection, a post is still liked.
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM reddit_bookmarks WHERE account_id=? AND kind='post' AND id=?)", a.ID, in.ID).Scan(&kept); err != nil || kept {
			return err
		}
		return plugin.Judge(ctx, tx, s.Services, a.ID, "reddit", in.Kind, in.ID, "", false)
	})
	if err == nil {
		s.bookmarked(a.ID, "removed", in)
		if in.Kind == "post" && !kept {
			plugin.SavesChanged.Publish(s.Publish, a.ID, plugin.Saves{Site: "reddit", Items: []plugin.Save{{Key: in.ID}}, Removed: true})
		}
	}
	return plugin.None{}, err
}

func (s *service) bookmarked(account int64, action string, at place) {
	bookmarksChanged.Publish(s.Publish, account, bookmarkChange{Action: action, Kind: at.Kind, ID: at.ID, List: at.List})
	if at.Kind == "post" && s.On("taste") {
		plugin.TasteChanged.Publish(s.Publish, account, plugin.TasteChange{Action: "asks"})
	}
}

type collection struct {
	Name string `json:"-" path:"name"`
}

type collectionRename struct {
	collection
	To string `json:"name"`
}

// renameCollection moves a collection's posts to another name, joining the one that has it.
func (s *service) renameCollection(ctx context.Context, a accounts.Account, in collectionRename) (plugin.None, error) {
	from, to := in.Name, strings.TrimSpace(in.To)
	if strings.EqualFold(from, likedList) || strings.EqualFold(to, likedList) {
		return plugin.None{}, plugin.ToolError{Message: "Liked cannot be renamed"}
	}
	if to == "" || len(to) > maxCollectionName {
		return plugin.None{}, plugin.ToolError{Message: "Name the collection in up to 80 characters"}
	}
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
		return plugin.None{}, err
	}
	bookmarksChanged.Publish(s.Publish, a.ID, bookmarkChange{Action: "renamed", List: to})
	return plugin.None{}, nil
}

// deleteCollection removes a collection, whose posts stay liked.
func (s *service) deleteCollection(ctx context.Context, a accounts.Account, in collection) (plugin.None, error) {
	name := in.Name
	if strings.EqualFold(name, likedList) {
		return plugin.None{}, plugin.ToolError{Message: "Liked cannot be deleted"}
	}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "UPDATE OR IGNORE reddit_bookmarks SET list=? WHERE account_id=? AND list=? AND kind='post'", likedList, a.ID, name); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "DELETE FROM reddit_bookmarks WHERE account_id=? AND list=? AND kind='post'", a.ID, name)
		return err
	})
	if err != nil {
		return plugin.None{}, err
	}
	bookmarksChanged.Publish(s.Publish, a.ID, bookmarkChange{Action: "removed", List: name})
	return plugin.None{}, nil
}
