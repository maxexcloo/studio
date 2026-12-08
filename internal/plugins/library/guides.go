package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func (l library) guides(w http.ResponseWriter, r *http.Request, a store.Account) {
	model := r.URL.Query().Get("model")
	task := r.URL.Query().Get("task")
	if model == "" || len(model) > 256 || len(task) > 80 {
		plugin.Problem(w, 400, "Choose a model and an optional prompting task")
		return
	}
	ctx := r.Context()
	if !respond(w, l.Store.CheckModel(ctx, a, model)) {
		return
	}
	result, err := BoundGuides(ctx, l.Store, a, model, task)
	if respond(w, err) {
		plugin.JSON(w, 200, map[string]any{"guides": result})
	}
}

// BoundGuides lists the prompting guides bound to a model, for every task or the one named.
func BoundGuides(ctx context.Context, db *store.Store, a store.Account, model, task string) ([]Entry, error) {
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
		defer rows.Close()
		for rows.Next() {
			entry, err := scan(rows)
			if err != nil {
				return err
			}
			result = append(result, entry)
		}
		return rows.Err()
	})
	return result, err
}

// GuideTexts are the instructions of the prompting guides bound to a model, for every task or
// the one named.
func GuideTexts(ctx context.Context, db *store.Store, a store.Account, model, task string) ([]string, error) {
	entries, err := BoundGuides(ctx, db, a, model, task)
	var guides []string
	for _, guide := range entries {
		var data struct{ Instruction string }
		if json.Unmarshal(guide.Data, &data) == nil && data.Instruction != "" {
			guides = append(guides, data.Instruction)
		}
	}
	return guides, err
}
