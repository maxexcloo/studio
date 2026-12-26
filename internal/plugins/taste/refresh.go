package taste

import (
	"context"
	"database/sql"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

var (
	refreshing     = events.Of[struct{}]("taste.refreshing")
	vectorsUpdated = events.Of[struct{}]("taste.vectors")
)

func (s *service) refresh(ctx context.Context, a store.Account, _ plugin.None) (plugin.None, error) {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		// Only the newest items' vectors are kept, so only they are read again.
		_, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO taste_dirty
		  SELECT account_id,id FROM (SELECT account_id,id FROM media WHERE account_id=?1 AND deleted_at IS NULL
		    ORDER BY id DESC LIMIT 2048)
		  UNION SELECT ?1,0`, a.ID)
		return err
	})
	if err == nil {
		s.stale(a.ID)
		s.signal()
		refreshing.Publish(s.Publish, a.ID, struct{}{})
	}
	return plugin.None{}, err
}
