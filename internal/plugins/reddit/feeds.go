package reddit

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

const maxFeeds = 100

// maxFeedSubreddits is the most subreddits Reddit combines in one listing (a multireddit).
const maxFeedSubreddits = 100

var feedID = regexp.MustCompile(`^[a-z0-9_-]{1,64}$`)
var subredditName = regexp.MustCompile(`^[a-z0-9_]{2,21}$`)

// feed is a named listing of several subreddits, or of one user's posts.
type feed struct {
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	Subreddits []string `json:"subreddits"`
	User       string   `json:"user,omitempty"`
}

// normalise lowercases, sorts and de-duplicates a feed's subreddits and checks its limits.
func (f *feed) normalise() bool {
	f.Name = strings.TrimSpace(f.Name)
	names := []string{}
	for _, name := range f.Subreddits {
		name = strings.ToLower(strings.TrimPrefix(strings.TrimSpace(name), "r/"))
		if !subredditName.MatchString(name) {
			return false
		}
		names = append(names, name)
	}
	slices.Sort(names)
	f.Subreddits = slices.Compact(names)
	f.User = strings.TrimSpace(f.User)
	return feedID.MatchString(f.ID) && f.Name != "" && len(f.Name) <= 80 && len(f.Subreddits) <= maxFeedSubreddits &&
		(len(f.Subreddits) > 0) != (f.User != "") && (f.User == "" || community.MatchString(f.User))
}

func (s *service) listFeeds(w http.ResponseWriter, r *http.Request, a store.Account) {
	list, err := s.readFeeds(r, a)
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	plugin.JSON(w, 200, map[string]any{"items": list})
}

// saveFeeds replaces the account's feeds with the ones given, in their order, so a move saves at once.
func (s *service) saveFeeds(w http.ResponseWriter, r *http.Request, a store.Account) {
	var input struct {
		Feeds []feed `json:"feeds"`
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	if len(input.Feeds) > maxFeeds {
		plugin.Problem(w, 400, "Keep at most 100 feeds")
		return
	}
	for i := range input.Feeds {
		if !input.Feeds[i].normalise() || slices.ContainsFunc(input.Feeds[:i], func(f feed) bool { return f.ID == input.Feeds[i].ID }) {
			plugin.Problem(w, 400, "Name each feed once and give it up to 100 subreddits or one user")
			return
		}
	}
	ctx := r.Context()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "DELETE FROM reddit_feeds WHERE account_id=?", a.ID); err != nil {
			return err
		}
		now := time.Now().UnixMilli()
		for i, f := range input.Feeds {
			names, _ := json.Marshal(f.Subreddits)
			if _, err := tx.ExecContext(ctx, "INSERT INTO reddit_feeds VALUES (?,?,?,?,?,?,?)", a.ID, f.ID, f.Name, string(names), f.User, now, i); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	s.Publish(a.ID, "feeds.changed", map[string]string{"action": "saved"})
	s.listFeeds(w, r, a)
}

func (s *service) readFeeds(r *http.Request, a store.Account) ([]feed, error) {
	ctx := r.Context()
	list := []feed{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id,name,subreddits,user FROM reddit_feeds
			WHERE account_id=? ORDER BY position,name COLLATE NOCASE,id`, a.ID)
		if err != nil {
			return err
		}
		list, err = store.Collect(rows, func(rows *sql.Rows) (feed, error) {
			var f feed
			var names string
			if err := rows.Scan(&f.ID, &f.Name, &names, &f.User); err != nil {
				return f, err
			}
			if err := json.Unmarshal([]byte(names), &f.Subreddits); err != nil {
				return f, err
			}
			return f, nil
		})
		return err
	})
	return list, err
}

// listHides answers what the account hid from its listings, newest first.
func (s *service) listHides(w http.ResponseWriter, r *http.Request, a store.Account) {
	items, err := s.hiding.List(r.Context(), a.ID)
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	plugin.JSON(w, 200, map[string]any{"items": items})
}

// changeHide hides something with PUT, naming it, and unhides it with DELETE.
func (s *service) changeHide(w http.ResponseWriter, r *http.Request, a store.Account) {
	var input plugin.Hide
	hide := (*plugin.Hide)(nil)
	if r.Method == http.MethodPut {
		if !plugin.Decode(w, r, &input) {
			return
		}
		hide = &input
	}
	change, taught, err := s.hiding.Change(r.Context(), a.ID, r.PathValue("kind"), r.PathValue("key"), hide)
	if !plugin.Respond(w, err, "") {
		return
	}
	s.Publish(a.ID, "hides.changed", change)
	if taught {
		s.PublishCore(a.ID, "taste.changed", map[string]string{"action": "asks"})
	}
	s.listHides(w, r, a)
}
