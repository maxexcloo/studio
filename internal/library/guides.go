package library

import (
	"context"
	"database/sql"
	"encoding/json"

	"github.com/maxexcloo/studio/internal/store"
)

// boundGuides lists the prompting guides bound to a model, for every task or the one named.
func boundGuides(ctx context.Context, db *store.Store, a store.Account, model, task string) ([]Entry, error) {
	result := []Entry{}
	err := db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+fields+` FROM library_items g WHERE g.owner_id=0 AND g.kind='guides'
			AND (g.uncensored=0 OR ?) AND EXISTS (
				SELECT 1 FROM library_items b WHERE b.owner_id=0 AND b.kind='guide-bindings'
				AND (b.uncensored=0 OR ?) AND b.data->>'guide'=g.id AND b.data->>'model'=?
				AND coalesce(b.data->>'task','') IN ('',?)) ORDER BY g.id LIMIT 100`,
			a.Access.Features["uncensoredModels"], a.Access.Features["uncensoredModels"], model, task)
		if err != nil {
			return err
		}
		result, err = store.Collect(rows, func(rows *sql.Rows) (Entry, error) { return scan(rows) })
		return err
	})
	return result, err
}

// GuideTexts are the instructions of the prompting guides for a model, for every task or the one
// named: those bound to the first of kin that has any, so a model without its own follows its
// family's (kin from radiance.Kin).
func GuideTexts(ctx context.Context, db *store.Store, a store.Account, kin []string, task string) ([]string, error) {
	var guides []string
	for _, model := range kin {
		entries, err := boundGuides(ctx, db, a, model, task)
		if err != nil {
			return nil, err
		}
		for _, guide := range entries {
			var data struct{ Instruction string }
			if json.Unmarshal(guide.Data, &data) == nil && data.Instruction != "" {
				guides = append(guides, data.Instruction)
			}
		}
		if len(guides) > 0 {
			break
		}
	}
	return guides, nil
}
