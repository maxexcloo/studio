package library

import (
	"database/sql"
	"net/http"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// loraUse is how many of the account's results ran with a LoRA, and the newest of them.
type loraUse struct {
	Name   string `json:"name"`
	Uses   int    `json:"uses"`
	Latest int64  `json:"latest"`
}

// loraUsage lists the account's LoRA use, for the composer's previews and Most Used sort.
func (l library) loraUsage(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !a.Access.Features["loras"] {
		plugin.Respond(w, store.ErrForbidden, notFound)
		return
	}
	list := []loraUse{}
	err := l.Store.Read(r.Context(), func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(r.Context(), `SELECT l.name,count(*),max(m.id) FROM media_loras l JOIN media m ON m.id=l.media_id
			WHERE l.account_id=? AND m.hidden=0 AND m.deleted_at IS NULL GROUP BY l.name ORDER BY l.name`, a.ID)
		if err != nil {
			return err
		}
		list, err = store.Collect(rows, func(rows *sql.Rows) (loraUse, error) {
			var use loraUse
			err := rows.Scan(&use.Name, &use.Uses, &use.Latest)
			return use, err
		})
		return err
	})
	if plugin.Respond(w, err, notFound) {
		plugin.JSON(w, http.StatusOK, map[string][]loraUse{"items": list})
	}
}
