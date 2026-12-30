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
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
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

type historyQuery struct {
	recordRef
	Before string `json:"-" query:"before"`
}

// history is a page of a record's versions, newest first, and the cursor of the next, 0 on the last.
type history struct {
	Versions []entryVersion `json:"versions"`
	Before   int64          `json:"before"`
}

func (l library) versions(ctx context.Context, a accounts.Account, in historyQuery) (history, error) {
	kind, id := in.Kind, in.ID
	owner, err := l.owner(ctx, a, in.recordRef, false)
	if err != nil {
		return history{}, err
	}
	before := int64(0)
	if in.Before != "" {
		before, err = strconv.ParseInt(in.Before, 10, 64)
		if err != nil || before < 1 {
			return history{}, plugin.ToolError{Message: "Choose a version cursor"}
		}
	}
	result := []entryVersion{}
	err = l.Store.Read(ctx, func(tx *sql.Tx) error {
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
		result, err = database.Collect(rows, func(rows *sql.Rows) (entryVersion, error) {
			v, err := scanVersion(rows)
			hideVersion(a, &v.Entry)
			return v, err
		})
		return err
	})
	if err == nil && before == 0 && len(result) == 0 {
		err = sql.ErrNoRows
	}
	if err != nil {
		return history{}, plugin.Missing(err, notFound)
	}
	var next int64
	if len(result) > 100 {
		result = result[:100]
		next = result[99].Version
	}
	return history{Versions: result, Before: next}, nil
}

type revertForm struct {
	recordRef
	Version int64 `json:"version"`
	From    int64 `json:"from"`
}

func (l library) revert(ctx context.Context, a accounts.Account, form revertForm) (Entry, error) {
	kind, id := form.Kind, form.ID
	owner, err := l.owner(ctx, a, form.recordRef, true)
	if err != nil {
		return Entry{}, err
	}
	if form.From < 1 || form.Version < 0 || form.Version == form.From {
		return Entry{}, plugin.ToolError{Message: "Choose a previous version and the current version"}
	}
	var restored Entry
	err = l.Store.Write(ctx, func(tx *sql.Tx) error {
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
		if err := keepVersion(ctx, tx, a, &record); err != nil {
			return err
		}
		record.Version = form.Version
		restored, err = save(ctx, tx, record, a.ID)
		return err
	})
	if err != nil {
		return Entry{}, plugin.Missing(err, notFound)
	}
	l.changed(ctx, itemSaved, restored)
	hideVersion(a, &restored)
	l.applyBase(ctx, restored)
	return restored, nil
}

// recordQuery asks for a page of a collection's records that match Query.
type recordQuery struct {
	collection
	Query string `json:"-" query:"q"`
	After string `json:"-" query:"after"`
}

type exported struct {
	Entries []Entry `json:"entries"`
}

func (l library) export(w http.ResponseWriter, r *http.Request, a accounts.Account) {
	kind := r.PathValue("kind")
	owner, ok := l.scope(kind, a)
	if !ok {
		plugin.Respond(w, accounts.ErrForbidden, notFound)
		return
	}
	result, err := allVisible(r.Context(), l.Store, owner, kind, a)
	if !plugin.Respond(w, err, notFound) {
		return
	}
	w.Header().Set("Content-Disposition", "attachment; filename=studio-library-"+kind+".json")
	plugin.JSON(w, 200, exported{result})
}

func allVisible(ctx context.Context, db *store.Store, owner int64, kind string, a accounts.Account) ([]Entry, error) {
	result := []Entry{}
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
