package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

type entryVersion struct {
	Entry
	SavedAt int64 `json:"savedAt"`
	// SavedBy names the account that saved the version; it is empty for Studio's own and older saves.
	SavedBy string `json:"savedBy"`
}

func scanVersion(row interface{ Scan(...any) error }) (entryVersion, error) {
	var v entryVersion
	var data string
	e := &v.Entry
	err := row.Scan(&e.Owner, &e.Kind, &e.ID, &e.Name, &e.Description, &data, &e.Uncensored, &e.Version, &v.SavedAt, &v.SavedBy)
	e.Data = json.RawMessage(data)
	return v, err
}

func (l library) versions(w http.ResponseWriter, r *http.Request, a store.Account) {
	kind, id := r.PathValue("kind"), r.PathValue("id")
	owner, ok := l.scope(kind, a)
	if !ok {
		plugin.Respond(w, store.ErrForbidden, notFound)
		return
	}
	ctx := r.Context()
	if kind == modelKind && !plugin.Respond(w, l.Store.CheckModel(ctx, a, id), notFound) {
		return
	}
	before := int64(0)
	if text := r.URL.Query().Get("before"); text != "" {
		var err error
		before, err = strconv.ParseInt(text, 10, 64)
		if err != nil || before < 1 {
			plugin.Problem(w, 400, "Choose a version cursor")
			return
		}
	}
	result := []entryVersion{}
	err := l.Store.Read(ctx, func(tx *sql.Tx) error {
		// A record marked uncensored hides the versions saved before it was.
		var hidden bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM library_items WHERE owner_id=? AND kind=? AND id=? AND uncensored=1 AND NOT ?)`,
			owner, kind, id, a.Access.Features["uncensoredModels"]).Scan(&hidden); err != nil || hidden {
			return err
		}
		rows, err := tx.QueryContext(ctx, "SELECT "+fields+`,saved_at,coalesce((SELECT name FROM accounts WHERE id=saved_by),'')
			FROM library_item_versions WHERE owner_id=? AND kind=? AND id=? AND (uncensored=0 OR ?)
			AND (?=0 OR version<?) ORDER BY version DESC LIMIT 101`, owner, kind, id, a.Access.Features["uncensoredModels"], before, before)
		if err != nil {
			return err
		}
		result, err = store.Collect(rows, func(rows *sql.Rows) (entryVersion, error) { return scanVersion(rows) })
		return err
	})
	if !plugin.Respond(w, err, notFound) {
		return
	}
	if before == 0 && len(result) == 0 {
		plugin.Respond(w, sql.ErrNoRows, notFound)
		return
	}
	var next int64
	if len(result) > 100 {
		result = result[:100]
		next = result[99].Version
	}
	plugin.JSON(w, 200, map[string]any{"versions": result, "before": next})
}

func (l library) revert(w http.ResponseWriter, r *http.Request, a store.Account) {
	kind, id := r.PathValue("kind"), r.PathValue("id")
	owner, ok := l.scope(kind, a)
	if !ok || (owner == 0 && a.Role != store.Administrator) {
		plugin.Respond(w, store.ErrForbidden, notFound)
		return
	}
	ctx := r.Context()
	if kind == modelKind && !plugin.Respond(w, l.Store.CheckModel(ctx, a, id), notFound) {
		return
	}
	var form struct {
		Version int64 `json:"version"`
		From    int64 `json:"from"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	if form.From < 1 || form.Version < 0 || form.Version == form.From {
		plugin.Problem(w, 400, "Choose a previous version and the current version")
		return
	}
	var restored Entry
	err := l.Store.Write(ctx, func(tx *sql.Tx) error {
		record, err := scan(tx.QueryRowContext(ctx, "SELECT "+fields+` FROM library_item_versions
			WHERE owner_id=? AND kind=? AND id=? AND version=? AND (uncensored=0 OR ?)`,
			owner, kind, id, form.From, a.Access.Features["uncensoredModels"]))
		if err != nil {
			return err
		}
		var current int64
		err = tx.QueryRowContext(ctx, `SELECT version FROM library_items WHERE owner_id=? AND kind=? AND id=?
			AND (uncensored=0 OR ?)`, owner, kind, id, a.Access.Features["uncensoredModels"]).Scan(&current)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if current != form.Version {
			return errConflict
		}
		record.Version = form.Version
		restored, err = save(ctx, tx, record, a.ID)
		return err
	})
	if plugin.Respond(w, err, notFound) {
		l.changed(ctx, "item.saved", restored)
		l.applyBase(ctx, restored)
		plugin.JSON(w, 200, restored)
	}
}

func (l library) export(w http.ResponseWriter, r *http.Request, a store.Account) {
	kind := r.PathValue("kind")
	owner, ok := l.scope(kind, a)
	if !ok {
		plugin.Respond(w, store.ErrForbidden, notFound)
		return
	}
	result, err := entries(r.Context(), l.Store, owner, kind, r.URL.Query().Get("q"), r.URL.Query().Get("after"), a, 501)
	if !plugin.Respond(w, err, notFound) {
		return
	}
	next := ""
	if len(result) > 500 {
		result = result[:500]
		next = result[499].ID
	}
	w.Header().Set("Content-Disposition", "attachment; filename=studio-library-"+kind+".json")
	plugin.JSON(w, 200, map[string]any{"entries": result, "nextCursor": next})
}

func allVisible(ctx context.Context, db *store.Store, owner int64, kind string, a store.Account) ([]Entry, error) {
	var result []Entry
	after := ""
	for {
		rows, err := entries(ctx, db, owner, kind, "", after, a, 256)
		if err != nil {
			return nil, err
		}
		result = append(result, rows...)
		if len(rows) < 256 {
			return result, nil
		}
		after = rows[len(rows)-1].ID
	}
}
