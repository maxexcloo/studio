package shares

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
)

// sharedLink is one of the account's public links that still opens something.
type sharedLink struct {
	ID string `json:"id"`
	// Kind is item, run or chat.
	Kind      string `json:"kind"`
	Title     string `json:"title"`
	CreatedAt int64  `json:"createdAt"`
	// EndsAt is when a run's link stops working; any other lasts until it is revoked.
	EndsAt int64 `json:"endsAt,omitempty"`
	// URL is empty for a link Studio can't sign again.
	URL string `json:"url,omitempty"`
	// Media are the gallery items an item's or a run's link shows, and MediaKind the first one's kind.
	Media     []int64 `json:"media,omitempty"`
	MediaKind string  `json:"mediaKind,omitempty"`
	ChatID    string  `json:"chatId,omitempty"`
}

// runChange is a run's link made or revoked.
type runChange struct {
	ID string `json:"id"`
}

var runChanged = events.Of[runChange]("shares.run.changed")

// links lists every link the account has shared that still opens something, newest first.
func (s *service) links(ctx context.Context, a accounts.Account, _ plugin.None) ([]sharedLink, error) {
	chats, err := s.chats(ctx, a, plugin.None{})
	if err != nil {
		return nil, err
	}
	var listed, runs []sharedLink
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT s.id,s.created_at,s.salt,s.token_hash,m.id,m.kind,m.title FROM media_shares s
			CROSS JOIN media m ON m.id=s.media_id WHERE m.account_id=? AND m.deleted_at IS NULL AND m.hidden=0`, a.ID)
		if err != nil {
			return err
		}
		if listed, err = database.Collect(rows, func(rows *sql.Rows) (sharedLink, error) {
			var signed share
			var item items.Media
			err := rows.Scan(&signed.ID, &signed.CreatedAt, &signed.salt, &signed.hash, &item.ID, &item.Kind, &item.Title)
			return sharedLink{ID: signed.ID, Kind: "item", Title: title(item), CreatedAt: signed.CreatedAt, URL: s.signed(signed),
				Media: []int64{item.ID}, MediaKind: item.Kind}, err
		}); err != nil {
			return err
		}
		const jobs = `(SELECT id FROM jobs WHERE account_id=r.account_id AND coalesce(group_id,id)=r.group_id)`
		const made = ` FROM media WHERE account_id=r.account_id AND deleted_at IS NULL AND hidden=0 AND job_id IN ` + jobs
		rows, err = tx.QueryContext(ctx, `SELECT r.token_hash,r.created_at,(SELECT json_group_array(id ORDER BY id)`+made+`),
				coalesce((SELECT kind`+made+` ORDER BY id LIMIT 1),''),coalesce((SELECT title`+made+` ORDER BY id LIMIT 1),''),
				coalesce((SELECT t.title FROM jobs j JOIN sets t ON t.id=j.set_id WHERE j.id IN `+jobs+` ORDER BY j.id LIMIT 1),''),
				EXISTS (SELECT 1 FROM jobs WHERE status IN ('queued','running','cancelling') AND id IN `+jobs+`)
			FROM shares_runs r WHERE r.account_id=? AND r.created_at>?`, a.ID, time.Now().Add(-runLife).UnixMilli())
		if err != nil {
			return err
		}
		runs, err = database.Collect(rows, func(rows *sql.Rows) (sharedLink, error) {
			link := sharedLink{Kind: "run"}
			var media []byte
			var first, set string
			var running bool
			err := rows.Scan(&link.ID, &link.CreatedAt, &media, &link.MediaKind, &first, &set, &running)
			if err == nil {
				err = json.Unmarshal(media, &link.Media)
			}
			link.Title, link.EndsAt = cmp.Or(set, first, "Results"), link.CreatedAt+runLife.Milliseconds()
			if len(link.Media) == 0 && !running {
				link.ID = ""
			}
			return link, err
		})
		return err
	})
	if err != nil {
		return nil, err
	}
	// A finished run with nothing left has no page.
	all := slices.DeleteFunc(append(listed, runs...), func(l sharedLink) bool { return l.ID == "" })
	for _, c := range chats {
		all = append(all, sharedLink{ID: c.ID, Kind: "chat", Title: c.Title, CreatedAt: c.CreatedAt, URL: c.URL, ChatID: c.ChatID})
	}
	slices.SortFunc(all, func(a, b sharedLink) int {
		return cmp.Or(cmp.Compare(b.CreatedAt, a.CreatedAt), cmp.Compare(a.ID, b.ID))
	})
	return all, nil
}

type sharedLinkRef struct {
	ID string `json:"-" path:"link"`
}

// revokeLink ends any of the account's links, whatever it opens.
func (s *service) revokeLink(ctx context.Context, a accounts.Account, in sharedLinkRef) (plugin.None, error) {
	var published func()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var media int64
		err := tx.QueryRowContext(ctx, `DELETE FROM media_shares WHERE id=?
			AND media_id IN (SELECT id FROM media WHERE id=media_shares.media_id AND account_id=?) RETURNING media_id`, in.ID, a.ID).Scan(&media)
		published = func() { linkRevoked.Publish(s.Publish, a.ID, linkChange{in.ID, media}) }
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		var chat string
		err = tx.QueryRowContext(ctx, `DELETE FROM shares_chats WHERE id=? AND account_id=? RETURNING chat_id`, in.ID, a.ID).Scan(&chat)
		published = func() { chatChanged.Publish(s.Publish, a.ID, chatChange{chat}) }
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		published = func() { runChanged.Publish(s.Publish, a.ID, runChange{in.ID}) }
		return tx.QueryRowContext(ctx, `DELETE FROM shares_runs WHERE token_hash=? AND account_id=? RETURNING token_hash`, in.ID, a.ID).Scan(&in.ID)
	})
	if err == nil {
		published()
	}
	return plugin.None{}, plugin.Missing(err, "Link not found")
}

// revokeAllLinks ends every link the account has shared, those to hidden items and spent runs
// included, with one event for the lot.
func (s *service) revokeAllLinks(ctx context.Context, a accounts.Account, _ plugin.None) (plugin.None, error) {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		for _, query := range []string{
			`DELETE FROM media_shares WHERE media_id IN (SELECT id FROM media WHERE id=media_shares.media_id AND account_id=?)`,
			`DELETE FROM shares_chats WHERE account_id=?`,
			`DELETE FROM shares_runs WHERE account_id=?`,
		} {
			if _, err := tx.ExecContext(ctx, query, a.ID); err != nil {
				return err
			}
		}
		return nil
	})
	if err == nil {
		linksRevoked.Publish(s.Publish, a.ID, struct{}{})
	}
	return plugin.None{}, err
}

func (s *service) linksTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action string `json:"action"`
		Link   string `json:"link"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	switch args.Action {
	case "list":
		return s.links(ctx, a, plugin.None{})
	case "revoke":
		return s.revokeLink(ctx, a, sharedLinkRef{args.Link})
	case "revoke_all":
		return s.revokeAllLinks(ctx, a, plugin.None{})
	}
	return nil, plugin.Choose([]string{"list", "revoke", "revoke_all"})
}

// asksRevoke has Chat hold a revoke until the person allows it, as a revoked link can't be restored.
func asksRevoke(raw json.RawMessage) bool {
	var args struct{ Action string }
	return json.Unmarshal(raw, &args) == nil && (args.Action == "revoke" || args.Action == "revoke_all")
}
