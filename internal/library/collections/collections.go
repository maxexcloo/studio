// Package collections is Library's records as people and models use them, a collection of each kind: listing,
// reading, saving, merging, reverting, reviewing, exporting and deleting them, with who may and what each
// change leads to beyond the record.
package collections

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"net/http"
	"strconv"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/details"
	"github.com/maxexcloo/studio/internal/library/files"
	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Service lists and changes the collections.
type Service struct {
	*core.Service
	templates *templates.Service
	loras     *loras.Service
	details   *details.Service
	files     *files.Service
}

func New(c *core.Service, t *templates.Service, l *loras.Service, d *details.Service, f *files.Service) *Service {
	return &Service{Service: c, templates: t, loras: l, details: d, files: f}
}

type listQuery struct {
	recordQuery
	Limit string `json:"-" query:"limit"`
}

type recordPage struct {
	Items      []records.Entry `json:"items"`
	NextCursor string          `json:"nextCursor"`
}

// List is a page of a collection's records, a LoRA's with what is installed and what is newer.
func (s *Service) List(ctx context.Context, a accounts.Account, in listQuery) (recordPage, error) {
	owner, ok := s.scope(in.Kind, a)
	if !ok {
		return recordPage{}, plugin.Refuse(http.StatusForbidden, "Library collection unavailable")
	}
	limit := 100
	if in.Limit != "" {
		n, err := strconv.Atoi(in.Limit)
		if err != nil || n < 1 || n > 100 {
			return recordPage{}, plugin.ToolError{Message: "Choose a limit from 1 to 100"}
		}
		limit = n
	}
	var items []records.Entry
	var recorded []string
	err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		if items, err = records.EntriesIn(ctx, tx, owner, in.Kind, in.Query, in.After, a, limit+1); err == nil && in.Kind == "loras" {
			recorded, err = loras.Recorded(ctx, tx)
		}
		return err
	})
	if err != nil {
		return recordPage{}, err
	}
	if in.Kind == "loras" {
		if items, err = s.loras.WithInstalled(ctx, a, items, recorded, in.Query, in.After); err != nil {
			return recordPage{}, err
		}
		if s.Enabled("civitai") {
			if err := s.loras.WithLatest(ctx, items); err != nil {
				return recordPage{}, err
			}
		}
		unloadable := s.Radiance.UnloadableLoRAs(ctx)
		for n := range items {
			items[n].Unloadable = unloadable[items[n].ID]
		}
	}
	if in.Kind == "styles" {
		templates.MarkCustomised(items)
	}
	cursor := ""
	if len(items) > limit {
		items = items[:limit]
		cursor = items[limit-1].ID
	}
	return recordPage{items, cursor}, nil
}

// recordRef is a route's record: its collection and ID.
type recordRef struct {
	core.Collection
	ID string `json:"-" path:"id"`
}

// owner is who holds a record the account may read, or change where change is set.
func (s *Service) owner(ctx context.Context, a accounts.Account, ref recordRef, change bool) (int64, error) {
	owner, ok := s.scope(ref.Kind, a)
	if !ok || change && owner == 0 && a.Role != accounts.Administrator {
		return 0, accounts.ErrForbidden
	}
	if ref.Kind == records.ModelKind {
		return owner, plugin.Missing(s.Store.Accounts.CheckModel(ctx, a, ref.ID), records.NotFound)
	}
	return owner, nil
}

// Item is one record.
func (s *Service) Item(ctx context.Context, a accounts.Account, ref recordRef) (records.Entry, error) {
	owner, err := s.owner(ctx, a, ref, false)
	if err != nil {
		return records.Entry{}, err
	}
	e, err := records.Get(ctx, s.Store, owner, ref.Kind, ref.ID)
	if err == nil && e.Uncensored && !a.Access.Features["uncensoredModels"] {
		err = sql.ErrNoRows
	}
	if err != nil {
		return records.Entry{}, plugin.Missing(err, records.NotFound)
	}
	records.HideVersion(a, &e)
	return e, nil
}

// RecordForm is a record as Put is sent it.
type RecordForm struct {
	recordRef
	records.Entry
}

// Put answers 201 for a new record and 200 for a changed one, so it can't be a plugin.Handle.
func (s *Service) Put(w http.ResponseWriter, r *http.Request, a accounts.Account) {
	var form records.Entry
	if !plugin.Decode(w, r, &form) {
		return
	}
	saved, err := s.saveItem(r.Context(), a, recordRef{core.Collection{Kind: r.PathValue("kind")}, r.PathValue("id")}, form)
	if plugin.Respond(w, err, records.NotFound) {
		status := 200
		if form.Version == 0 {
			status = 201
		}
		plugin.JSON(w, status, saved)
	}
}

func (s *Service) saveItem(ctx context.Context, a accounts.Account, ref recordRef, form records.Entry) (records.Entry, error) {
	owner, err := s.owner(ctx, a, ref, true)
	if err != nil {
		return records.Entry{}, err
	}
	form.Owner, form.Kind, form.ID = owner, ref.Kind, ref.ID
	if form.Uncensored && !a.Access.Features["uncensoredModels"] {
		return records.Entry{}, accounts.FeatureError("uncensoredModels")
	}
	if err := valid(&form); err != nil {
		return records.Entry{}, err
	}
	var saved records.Entry
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		err := records.KeepVersion(ctx, tx, a, &form)
		if err == nil {
			saved, err = records.Save(ctx, tx, form, a.ID)
		}
		return err
	})
	if err != nil {
		return records.Entry{}, plugin.Missing(err, records.NotFound)
	}
	s.Changed(ctx, core.ItemSaved, saved)
	s.files.ApplyBase(ctx, saved)
	records.HideVersion(a, &saved)
	return saved, nil
}

type deletion struct {
	recordRef
	Version string `json:"-" query:"version"`
}

// deleted answers a deletion. Warning says what of it is left.
type deleted struct {
	Warning string `json:"warning,omitempty"`
}

// Delete deletes a record at the version read, and a LoRA's file with it.
func (s *Service) Delete(ctx context.Context, a accounts.Account, in deletion) (deleted, error) {
	kind, id := in.Kind, in.ID
	owner, err := s.owner(ctx, a, in.recordRef, true)
	if err != nil {
		return deleted{}, err
	}
	version, err := strconv.ParseInt(in.Version, 10, 64)
	if err != nil || version <= 0 {
		return deleted{}, plugin.ToolError{Message: "Provide the record version"}
	}
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, `DELETE FROM library_items WHERE owner_id=? AND kind=? AND id=?
			AND version=? AND (uncensored=0 OR ?) RETURNING id`, owner, kind, id, version, a.Access.Features["uncensoredModels"]).Scan(&id)
		if errors.Is(err, sql.ErrNoRows) {
			return records.ErrConflict
		}
		if err == nil && owner == 0 && kind == records.ModelKind {
			_, err = tx.ExecContext(ctx, "DELETE FROM restricted_models WHERE model=?", id)
		}
		return err
	})
	if err != nil {
		return deleted{}, err
	}
	// A LoRA's file goes with its record, or it would be listed again as an unsaved row.
	var out deleted
	if kind == "loras" && owner == 0 && s.Agent != nil {
		err = s.files.Drop(ctx, files.FolderFile{Directory: "loras", Name: id + ".safetensors"})
		if missing, ok := errors.AsType[*agent.Error](err); ok && missing.Status == 404 {
			err = nil
		}
		// The record is gone all the same.
		if err != nil {
			slog.Warn("Could not remove a deleted LoRA's file", "lora", id, "error", err)
			out.Warning = "The LoRA's record is deleted, but its file could not be removed, so it is still listed"
		}
	}
	s.Changed(ctx, core.ItemDeleted, records.Entry{Owner: owner, Kind: kind, ID: id, Version: version})
	return out, nil
}
