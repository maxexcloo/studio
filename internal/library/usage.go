package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// loraUse is how many of the account's results ran with a LoRA, and the newest of them.
type loraUse struct {
	Name   string `json:"name"`
	Uses   int    `json:"uses"`
	Latest int64  `json:"latest"`
}

type loraUses struct {
	Items []loraUse `json:"items"`
	// Stacks are the combinations the account likes most, best first.
	Stacks []likedStack `json:"stacks"`
}

// likedStack is LoRAs the account liked together, at the strengths of the newest result it liked.
type likedStack struct {
	LoRAs []store.LoRA `json:"loras"`
	Liked int          `json:"liked"`
}

// likedStacks suggests the combinations the account has liked three times or more, and at least as
// often as it likes anything, leaving out any with a LoRA it can't use.
func (l library) likedStacks(ctx context.Context, a store.Account) ([]likedStack, error) {
	restricted, err := RestrictedLoRAs(ctx, l.Store, a)
	if err != nil {
		return nil, err
	}
	out := []likedStack{}
	err = l.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `WITH stacked AS (
				SELECT media_id,group_concat(name,char(10) ORDER BY name) names FROM media_loras WHERE account_id=?1 GROUP BY media_id HAVING count(*)>1
			), liked AS (
				SELECT max(CASE WHEN m.verdict='star' THEN m.id END) newest,sum(m.verdict='star') likes FROM stacked s JOIN media m ON m.id=s.media_id
				WHERE m.verdict IN ('star','hide') AND m.deleted_at IS NULL GROUP BY s.names
				HAVING likes>=3 AND avg(m.verdict='star')>=(SELECT avg(verdict='star') FROM media WHERE account_id=?1 AND verdict IN ('star','hide') AND deleted_at IS NULL)
			) SELECT coalesce(m.settings->'$.loras','[]'),liked.likes FROM liked JOIN media m ON m.id=liked.newest ORDER BY liked.likes DESC,m.id DESC LIMIT 5`, a.ID)
		if err != nil {
			return err
		}
		out, err = store.Collect(rows, func(rows *sql.Rows) (likedStack, error) {
			var s likedStack
			var raw string
			if err := rows.Scan(&raw, &s.Liked); err != nil {
				return s, err
			}
			return s, json.Unmarshal([]byte(raw), &s.LoRAs)
		})
		return err
	})
	return slices.DeleteFunc(out, func(s likedStack) bool {
		return len(s.LoRAs) < 2 || slices.ContainsFunc(s.LoRAs, func(l store.LoRA) bool { return restricted[store.LoRAKey(l.Name)] })
	}), err
}

// loraUsage lists the account's LoRA use, for the composer's previews, Most Used sort and stacks.
func (l library) loraUsage(ctx context.Context, a store.Account, _ plugin.None) (loraUses, error) {
	if !a.Access.Features["loras"] {
		return loraUses{}, store.ErrForbidden
	}
	list := []loraUse{}
	err := l.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT l.name,count(*),max(m.id) FROM media_loras l JOIN media m ON m.id=l.media_id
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
	if err != nil {
		return loraUses{}, err
	}
	stacks, err := l.likedStacks(ctx, a)
	return loraUses{list, stacks}, err
}
