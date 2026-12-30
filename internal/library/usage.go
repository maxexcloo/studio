package library

import (
	"context"
	"database/sql"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

// loraUse is how many of the account's results ran with a LoRA, and the newest of them.
type loraUse struct {
	Name   string `json:"name"`
	Uses   int    `json:"uses"`
	Latest int64  `json:"latest"`
}

type loraUses struct {
	Items []loraUse `json:"items"`
}

// loraUsage lists the account's LoRA use, for the composer's previews and Most Used sort.
func (l library) loraUsage(ctx context.Context, a accounts.Account, _ plugin.None) (loraUses, error) {
	if !a.Access.Features["loras"] {
		return loraUses{}, accounts.ErrForbidden
	}
	list := []loraUse{}
	err := l.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT l.name,count(*),max(m.id) FROM media_loras l JOIN media m ON m.id=l.media_id
			WHERE l.account_id=? AND m.hidden=0 AND m.deleted_at IS NULL GROUP BY l.name ORDER BY l.name`, a.ID)
		if err != nil {
			return err
		}
		list, err = database.Collect(rows, func(rows *sql.Rows) (loraUse, error) {
			var use loraUse
			err := rows.Scan(&use.Name, &use.Uses, &use.Latest)
			return use, err
		})
		return err
	})
	return loraUses{list}, err
}
