package reddit

import (
	"context"
	"database/sql"
	"encoding/json"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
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

type feedList struct {
	Items []feed `json:"items"`
}

func (s *service) listFeeds(ctx context.Context, a accounts.Account, _ plugin.None) (feedList, error) {
	var list feedList
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id,name,subreddits,user FROM reddit_feeds
			WHERE account_id=? ORDER BY position,name COLLATE NOCASE,id`, a.ID)
		if err != nil {
			return err
		}
		list.Items, err = database.Collect(rows, func(rows *sql.Rows) (feed, error) {
			var f feed
			var names string
			if err := rows.Scan(&f.ID, &f.Name, &names, &f.User); err != nil {
				return f, err
			}
			return f, json.Unmarshal([]byte(names), &f.Subreddits)
		})
		return err
	})
	return list, err
}

type feedsForm struct {
	Feeds []feed `json:"feeds"`
}

// saveFeeds replaces the account's feeds with the ones given, in their order, so a move saves at once.
func (s *service) saveFeeds(ctx context.Context, a accounts.Account, input feedsForm) (feedList, error) {
	if len(input.Feeds) > maxFeeds {
		return feedList{}, plugin.ToolError{Message: "Keep at most 100 feeds"}
	}
	for i := range input.Feeds {
		if !input.Feeds[i].normalise() || slices.ContainsFunc(input.Feeds[:i], func(f feed) bool { return f.ID == input.Feeds[i].ID }) {
			return feedList{}, plugin.ToolError{Message: "Name each feed once and give it up to 100 subreddits or one user"}
		}
	}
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
		return feedList{}, err
	}
	feedsChanged.Publish(s.Publish, a.ID, feedsChange{"saved"})
	return s.listFeeds(ctx, a, plugin.None{})
}
