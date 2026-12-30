package collections

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

type entryVersion struct {
	records.Entry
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

// Versions is a page of a record's versions.
func (s *Service) Versions(ctx context.Context, a accounts.Account, in historyQuery) (history, error) {
	kind, id := in.Kind, in.ID
	owner, err := s.owner(ctx, a, in.recordRef, false)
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
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		// A record marked uncensored hides the versions saved before it was.
		var hidden bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM library_items WHERE owner_id=? AND kind=? AND id=? AND uncensored=1 AND NOT ?)`,
			owner, kind, id, a.Access.Features["uncensoredModels"]).Scan(&hidden); err != nil || hidden {
			return err
		}
		rows, err := tx.QueryContext(ctx, "SELECT "+records.Fields+`,saved_at,coalesce((SELECT name FROM accounts WHERE id=saved_by),'')
			FROM library_item_versions WHERE owner_id=? AND kind=? AND id=? AND (uncensored=0 OR ?)
			AND (?=0 OR version<?) ORDER BY version DESC LIMIT 101`, owner, kind, id, a.Access.Features["uncensoredModels"], before, before)
		if err != nil {
			return err
		}
		result, err = database.Collect(rows, func(rows *sql.Rows) (entryVersion, error) {
			v, err := scanVersion(rows)
			records.HideVersion(a, &v.Entry)
			return v, err
		})
		return err
	})
	if err == nil && before == 0 && len(result) == 0 {
		err = sql.ErrNoRows
	}
	if err != nil {
		return history{}, plugin.Missing(err, records.NotFound)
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

func (s *Service) revert(ctx context.Context, a accounts.Account, form revertForm) (records.Entry, error) {
	kind, id := form.Kind, form.ID
	owner, err := s.owner(ctx, a, form.recordRef, true)
	if err != nil {
		return records.Entry{}, err
	}
	if form.From < 1 || form.Version < 0 || form.Version == form.From {
		return records.Entry{}, plugin.ToolError{Message: "Choose a previous version and the current version"}
	}
	var restored records.Entry
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		record, err := records.Scan(tx.QueryRowContext(ctx, "SELECT "+records.Fields+` FROM library_item_versions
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
			return records.ErrConflict
		}
		if err := records.KeepVersion(ctx, tx, a, &record); err != nil {
			return err
		}
		record.Version = form.Version
		restored, err = records.Save(ctx, tx, record, a.ID)
		return err
	})
	if err != nil {
		return records.Entry{}, plugin.Missing(err, records.NotFound)
	}
	s.Changed(ctx, core.ItemSaved, restored)
	records.HideVersion(a, &restored)
	s.files.ApplyBase(ctx, restored)
	return restored, nil
}

// recordQuery asks for a page of a collection's records that match Query.
type recordQuery struct {
	core.Collection
	Query string `json:"-" query:"q"`
	After string `json:"-" query:"after"`
}

// Exported is a collection as a file.
type Exported struct {
	Entries []records.Entry `json:"entries"`
}

// Export sends a collection as a file.
func (s *Service) Export(w http.ResponseWriter, r *http.Request, a accounts.Account) {
	kind := r.PathValue("kind")
	owner, ok := s.scope(kind, a)
	if !ok {
		plugin.Respond(w, accounts.ErrForbidden, records.NotFound)
		return
	}
	result, err := records.AllVisible(r.Context(), s.Store, owner, kind, a)
	if !plugin.Respond(w, err, records.NotFound) {
		return
	}
	w.Header().Set("Content-Disposition", "attachment; filename=studio-library-"+kind+".json")
	plugin.JSON(w, 200, Exported{result})
}
