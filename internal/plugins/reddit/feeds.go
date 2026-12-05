package reddit

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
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
	list, err := s.readFeeds(r, a, "")
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	plugin.JSON(w, 200, map[string]any{"items": list})
}

// saveFeeds replaces the account's feeds with the ones given, so a move between feeds saves at once.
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
		for _, f := range input.Feeds {
			names, _ := json.Marshal(f.Subreddits)
			if _, err := tx.ExecContext(ctx, "INSERT INTO reddit_feeds VALUES (?,?,?,?,?,?)", a.ID, f.ID, f.Name, string(names), f.User, now); err != nil {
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

func (s *service) deleteFeed(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM reddit_feeds WHERE account_id=? AND id=?", a.ID, r.PathValue("id"))
		return err
	})
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	s.Publish(a.ID, "feeds.changed", map[string]string{"action": "deleted", "id": r.PathValue("id")})
	w.WriteHeader(204)
}

func (s *service) readFeeds(r *http.Request, a store.Account, id string) ([]feed, error) {
	ctx := r.Context()
	list := []feed{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id,name,subreddits,user FROM reddit_feeds
			WHERE account_id=? AND (?='' OR id=?) ORDER BY name COLLATE NOCASE,id`, a.ID, id, id)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var f feed
			var names string
			if err := rows.Scan(&f.ID, &f.Name, &names, &f.User); err != nil {
				return err
			}
			if err := json.Unmarshal([]byte(names), &f.Subreddits); err != nil {
				return err
			}
			list = append(list, f)
		}
		return rows.Err()
	})
	return list, err
}

// feedPosts lists a feed's subreddits together, as Reddit's multi-subreddit listing does.
func (s *service) feedPosts(w http.ResponseWriter, r *http.Request, a store.Account) {
	list, err := s.readFeeds(r, a, r.PathValue("id"))
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	if len(list) == 0 {
		plugin.Problem(w, 404, "Reddit feed not found")
		return
	}
	f := list[0]
	sort, ok := listingSort(w, r, f.User != "")
	if !ok {
		return
	}
	query, ok := feedQuery(w, r)
	if !ok {
		return
	}
	endpoint := "/r/" + strings.Join(f.Subreddits, "+") + "/" + sort + ".json"
	if f.User != "" {
		endpoint = "/user/" + f.User + "/submitted.json"
		query.Set("sort", sort)
	}
	s.list(w, r, a, endpoint, query)
}

type availability struct {
	Subreddit string         `json:"subreddit"`
	Status    subredditState `json:"status"`
	Similar   string         `json:"similar"`
}

// subredditState is whether a subreddit can be browsed, or why not.
type subredditState string

const (
	stateAvailable   subredditState = "available"
	stateBanned      subredditState = "banned"
	stateMissing     subredditState = "missing"
	statePrivate     subredditState = "private"
	stateQuarantined subredditState = "quarantined"
	stateRestricted  subredditState = "restricted"
	// stateRateLimited, stateUnauthorised and stateUnavailable say Reddit turned Studio away, not
	// the subreddit: too many requests, rejected credentials, or Reddit down or out of reach.
	stateRateLimited  subredditState = "rate-limited"
	stateUnauthorised subredditState = "unauthorised"
	stateUnavailable  subredditState = "unavailable"
	stateUnknown      subredditState = "unknown"
)

// statusCache shares what Reddit says about a subreddit between accounts for a while.
type statusCache struct {
	mu      sync.Mutex
	entries map[string]statusEntry
}

type statusEntry struct {
	status subredditState
	until  time.Time
}

// status reports whether a subreddit can be browsed, or why not.
func (s *service) status(w http.ResponseWriter, r *http.Request, a store.Account) {
	name := strings.ToLower(r.PathValue("name"))
	if !subredditName.MatchString(name) {
		plugin.Problem(w, 400, "Choose a subreddit")
		return
	}
	similar := "https://anvaka.github.io/redsim/#!?q=" + url.QueryEscape(name)
	s.statuses.mu.Lock()
	cached, ok := s.statuses.entries[name]
	s.statuses.mu.Unlock()
	if ok && time.Now().Before(cached.until) {
		plugin.JSON(w, 200, availability{name, cached.status, similar})
		return
	}
	var about struct {
		Kind string
		Data struct {
			Type string `json:"subreddit_type"`
		}
	}
	err := s.client.JSON(r.Context(), "GET", "/r/"+name+"/about.json?raw_json=1", nil, &about)
	state := aboutState(err, about.Kind, about.Data.Type)
	if r.Context().Err() != nil {
		return
	}
	ttl := 15 * time.Minute
	switch state {
	case stateRateLimited, stateUnauthorised, stateUnavailable, stateUnknown:
		ttl = time.Minute
	}
	s.statuses.mu.Lock()
	if len(s.statuses.entries) >= 4096 {
		clear(s.statuses.entries)
	}
	s.statuses.entries[name] = statusEntry{state, time.Now().Add(ttl)}
	s.statuses.mu.Unlock()
	plugin.JSON(w, 200, availability{name, state, similar})
}

// aboutState reads a subreddit's about page. Reddit answers a missing subreddit with 404, or
// with a redirect to search (an empty listing when followed), and a hidden one with its reason.
func aboutState(err error, kind, subredditType string) subredditState {
	var upstream *remote.Error
	switch {
	case err == nil && kind == "Listing":
		return stateMissing
	case err == nil:
		switch subredditType {
		case "public", "archived", "user", "employees_only":
			return stateAvailable
		case "private":
			return statePrivate
		case "restricted", "gold_restricted":
			return stateRestricted
		}
		return stateUnknown
	case !errors.As(err, &upstream):
		return stateUnavailable
	}
	var reason struct{ Reason string }
	_ = json.Unmarshal([]byte(upstream.Detail), &reason)
	switch reason.Reason {
	case "banned":
		return stateBanned
	case "private":
		return statePrivate
	case "quarantined":
		return stateQuarantined
	case "gold_only":
		return stateRestricted
	}
	switch {
	case upstream.Status == 404 || upstream.Status >= 300 && upstream.Status < 400:
		return stateMissing
	case upstream.Status == 401 || upstream.Status == 403:
		return stateUnauthorised
	case upstream.Status == 429:
		return stateRateLimited
	case upstream.Status >= 500:
		return stateUnavailable
	}
	return stateUnknown
}
