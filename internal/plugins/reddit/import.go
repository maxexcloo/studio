package reddit

import (
	"context"
	"database/sql"
	"encoding/json"
	"io/fs"
	"regexp"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

// legacyUserFeed is the one user page legacy saved as a feed: the posts the user submitted.
var legacyUserFeed = regexp.MustCompile(`^/user/([\w-]{1,20})/submitted$`)

// LegacyFeed is a feed legacy saved: a name and the Redlib path it opened, `/r/a+b` or
// `/user/name/submitted`.
type LegacyFeed struct{ ID, Name, Path string }

// feed reports the feed a legacy one becomes, and whether Studio can hold it.
func (l LegacyFeed) feed() (feed, bool) {
	f := feed{ID: l.ID, Name: l.Name}
	if names, ok := strings.CutPrefix(l.Path, "/r/"); ok {
		f.Subreddits = strings.Split(names, "+")
	} else if user := legacyUserFeed.FindStringSubmatch(l.Path); user != nil {
		f.User = user[1]
	}
	return f, f.normalise()
}

// Valid reports whether Studio can hold the feed.
func (l LegacyFeed) Valid() bool {
	_, ok := l.feed()
	return ok
}

// ImportFeeds saves an account's valid legacy feeds, replacing their earlier imports.
func ImportFeeds(ctx context.Context, db *store.Store, account int64, feeds []LegacyFeed) error {
	migrations, _ := fs.Sub(contents, "migrations")
	if err := db.MigratePlugin(ctx, "reddit", migrations); err != nil {
		return err
	}
	return db.Write(ctx, func(tx *sql.Tx) error {
		now := time.Now().UnixMilli()
		for _, l := range feeds {
			f, _ := l.feed()
			names, _ := json.Marshal(f.Subreddits)
			if _, err := tx.ExecContext(ctx, `INSERT INTO reddit_feeds VALUES (?,?,?,?,?,?) ON CONFLICT(account_id,id)
				DO UPDATE SET name=excluded.name,subreddits=excluded.subreddits,user=excluded.user,updated_at=excluded.updated_at`,
				account, f.ID, f.Name, string(names), f.User, now); err != nil {
				return err
			}
		}
		return nil
	})
}
