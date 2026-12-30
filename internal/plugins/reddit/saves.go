package reddit

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// shareLiked tells other parts of a post just liked, by its first image or video: a post is one thing
// saved however many it holds. One without media, or from a blocked subreddit, is nothing to make from.
func (s *service) shareLiked(account int64, p *post) {
	if p == nil || len(p.Media) == 0 || s.hides(p.Subreddit) {
		return
	}
	plugin.SavesChanged.Publish(s.Publish, account, plugin.Saves{Site: "reddit", Items: []plugin.Save{{Key: p.ID, Kind: p.Media[0].Kind}}})
}

// saved reads a post the account liked as it was then, else as it is now; sql.ErrNoRows where it has
// nothing to show.
func (s *service) saved(ctx context.Context, a accounts.Account, key string) (plugin.Saved, error) {
	var raw string
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT post FROM reddit_bookmarks WHERE account_id=? AND kind='post' AND id=? AND post!='' LIMIT 1", a.ID, key).Scan(&raw)
	})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return plugin.Saved{}, err
	}
	var p post
	if raw != "" {
		if err := json.Unmarshal([]byte(raw), &p); err != nil {
			return plugin.Saved{}, err
		}
	} else {
		found, err := s.available(ctx, key, "")
		if err != nil {
			return plugin.Saved{}, err
		}
		p = *found
	}
	if len(p.Media) == 0 || s.hides(p.Subreddit) {
		return plugin.Saved{}, sql.ErrNoRows
	}
	first := p.Media[0]
	out := plugin.Saved{Kind: first.Kind, Title: strings.TrimSpace(p.Title), Caption: strings.TrimSpace(first.Caption)}
	if p.Metadata != nil {
		out.Prompt = p.Metadata.Prompt
	}
	if first.Width > 0 && first.Height > 0 {
		out.Shape = float64(first.Width) / float64(first.Height)
	}
	// A post kept as text names its still only in its thumbnail's address.
	if path := cmp.Or(first.still, thumbPath(first.Thumbnail), first.Path); validPath(mediaPath, path) {
		out.Picture = plugin.Picture{Key: path, Fetch: s.fetchMedia(path)}
	}
	return out, nil
}
