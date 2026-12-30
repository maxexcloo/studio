package library

import (
	"context"
	"database/sql"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// markReviewed marks a model, LoRA, template or guide reviewed by the administrator asking.
func (l library) markReviewed(ctx context.Context, a accounts.Account, in recordRef) (Entry, error) {
	owner, ok := l.scope(in.Kind, a)
	if !ok || a.Role != accounts.Administrator {
		return Entry{}, accounts.ErrForbidden
	}
	var marked Entry
	err := l.Store.Write(ctx, func(tx *sql.Tx) error {
		e := Entry{Owner: owner, Kind: in.Kind, ID: in.ID}
		if err := review(ctx, tx, e, a.ID); err != nil {
			return err
		}
		var err error
		marked, err = reread(ctx, tx, e)
		return err
	})
	if err != nil {
		return Entry{}, plugin.Missing(err, notFound)
	}
	l.changed(ctx, itemSaved, marked)
	return marked, nil
}

// unreviewed lists up to 50 of a collection's records no one has reviewed yet.
func unreviewed(ctx context.Context, db *store.Store, owner int64, kind string, a accounts.Account) ([]Entry, error) {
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
