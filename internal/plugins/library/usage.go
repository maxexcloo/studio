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
		respond(w, store.ErrForbidden)
		return
	}
	list := []loraUse{}
	err := l.Store.Read(r.Context(), func(tx *sql.Tx) error {
		// A run names a LoRA as "name:strength" or as an object with a name.
		rows, err := tx.QueryContext(r.Context(), `WITH used AS (
			SELECT m.id,CASE WHEN l.type='object' THEN json_extract(l.value,'$.name')
			 WHEN instr(l.value,':')>0 THEN substr(l.value,1,instr(l.value,':')-1) ELSE l.value END AS name
			FROM media m, json_each(m.params,'$.loras') l
			WHERE m.account_id=? AND m.hidden=0 AND m.deleted_at IS NULL
		)
		SELECT name,count(*),max(id) FROM used WHERE name!='' GROUP BY name ORDER BY name`, a.ID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var use loraUse
			if err := rows.Scan(&use.Name, &use.Uses, &use.Latest); err != nil {
				return err
			}
			list = append(list, use)
		}
		return rows.Err()
	})
	if respond(w, err) {
		plugin.JSON(w, http.StatusOK, map[string][]loraUse{"items": list})
	}
}
