package taste

import (
	"context"
	"database/sql"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

var refreshing = events.Of[struct{}]("taste.refreshing")

// refresh reads what an account's ratings and creations teach again, as they count by their age too,
// and has the worker group them by theme next.
func (s *service) refresh(ctx context.Context, a accounts.Account, _ plugin.None) (plugin.None, error) {
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE taste_themes SET due_at=0 WHERE account_id=?", a.ID)
		return err
	}); err != nil {
		return plugin.None{}, err
	}
	s.signal()
	s.stale(a.ID)
	refreshing.Publish(s.Publish, a.ID, struct{}{})
	return plugin.None{}, nil
}
