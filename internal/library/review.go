package library

import (
	"context"
	"database/sql"
	"net/http"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// markReviewed marks a model, LoRA, template or guide reviewed by the administrator asking.
func (l library) markReviewed(w http.ResponseWriter, r *http.Request, a store.Account) {
	kind, id := r.PathValue("kind"), r.PathValue("id")
	owner, ok := l.scope(kind, a)
	if !ok || a.Role != store.Administrator {
		plugin.Respond(w, store.ErrForbidden, notFound)
		return
	}
	ctx := r.Context()
	var marked Entry
	err := l.Store.Write(ctx, func(tx *sql.Tx) error {
		e := Entry{Owner: owner, Kind: kind, ID: id}
		if err := review(ctx, tx, e, a.ID); err != nil {
			return err
		}
		var err error
		marked, err = reread(ctx, tx, e)
		return err
	})
	if plugin.Respond(w, err, notFound) {
		l.changed(ctx, "item.saved", marked)
		plugin.JSON(w, 200, marked)
	}
}

// unreviewed lists up to 50 of a collection's records no one has reviewed yet.
func unreviewed(ctx context.Context, db *store.Store, owner int64, kind string, a store.Account) ([]Entry, error) {
	found := []Entry{}
	for after := ""; ; {
		page, err := entries(ctx, db, owner, kind, "", after, a, 256)
		if err != nil || len(page) == 0 {
			return found, err
		}
		for _, e := range page {
			if e.Reviewed == nil {
				if found = append(found, e); len(found) == 50 {
					return found, nil
				}
			}
		}
		after = page[len(page)-1].ID
	}
}

// Unreviewed names a collection's records no administrator has reviewed, which choosers leave out
// unless something already uses one. What has no record counts as reviewed.
func Unreviewed(ctx context.Context, db *store.Store, kind string) (map[string]bool, error) {
	ids := map[string]bool{}
	err := db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT id FROM library_items WHERE owner_id=0 AND kind=? AND reviewed_at IS NULL", kind)
		if err != nil {
			return err
		}
		names, err := store.Collect(rows, func(rows *sql.Rows) (string, error) {
			var id string
			return id, rows.Scan(&id)
		})
		for _, id := range names {
			ids[id] = true
		}
		return err
	})
	return ids, err
}
