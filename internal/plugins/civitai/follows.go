package civitai

import (
	"context"
	"database/sql"
	"regexp"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

const maxFollows = 100

var creatorName = regexp.MustCompile(`^[\w.-]{1,64}$`)

type followList struct {
	Items []string `json:"items"`
}

// listFollows answers the creators an account follows, A–Z. Studio keeps them itself: Civitai's
// public API has no follow of its own.
func (s *service) listFollows(ctx context.Context, a store.Account, _ plugin.None) (followList, error) {
	var list followList
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT username FROM civitai_follows
			WHERE account_id=? ORDER BY username`, a.ID)
		if err != nil {
			return err
		}
		list.Items, err = store.Collect(rows, func(rows *sql.Rows) (string, error) {
			var name string
			err := rows.Scan(&name)
			return name, err
		})
		return err
	})
	return list, err
}

func (s *service) follow(ctx context.Context, a store.Account, in creatorRef) (followList, error) {
	if !creatorName.MatchString(in.Username) {
		return followList{}, plugin.ToolError{Message: "Name a Civitai creator"}
	}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var others int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM civitai_follows WHERE account_id=? AND username<>?", a.ID, in.Username).Scan(&others); err != nil {
			return err
		}
		if others >= maxFollows {
			return plugin.InputError("Follow at most 100 creators")
		}
		_, err := tx.ExecContext(ctx, "INSERT INTO civitai_follows VALUES (?,?,?) ON CONFLICT DO NOTHING", a.ID, in.Username, time.Now().UnixMilli())
		return err
	})
	if err != nil {
		return followList{}, err
	}
	s.Publish(a.ID, "follows.changed", map[string]string{"action": "followed", "username": in.Username})
	return s.listFollows(ctx, a, plugin.None{})
}

func (s *service) unfollow(ctx context.Context, a store.Account, in creatorRef) (followList, error) {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM civitai_follows WHERE account_id=? AND username=?", a.ID, in.Username)
		return err
	})
	if err != nil {
		return followList{}, err
	}
	s.Publish(a.ID, "follows.changed", map[string]string{"action": "unfollowed", "username": in.Username})
	return s.listFollows(ctx, a, plugin.None{})
}
