package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strconv"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/models"
)

type listQuery struct {
	recordQuery
	Limit string `json:"-" query:"limit"`
}

type recordPage struct {
	Items      []records.Entry `json:"items"`
	NextCursor string          `json:"nextCursor"`
}

func (l library) list(ctx context.Context, a accounts.Account, in listQuery) (recordPage, error) {
	owner, ok := l.scope(in.Kind, a)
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
	err := l.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		if items, err = records.EntriesIn(ctx, tx, owner, in.Kind, in.Query, in.After, a, limit+1); err == nil && in.Kind == "loras" {
			recorded, err = recordedLoras(ctx, tx)
		}
		return err
	})
	if err != nil {
		return recordPage{}, err
	}
	if in.Kind == "loras" {
		if items, err = l.withInstalled(ctx, a, items, recorded, in.Query, in.After); err != nil {
			return recordPage{}, err
		}
		if l.Enabled("civitai") {
			if err := l.withLatest(ctx, items); err != nil {
				return recordPage{}, err
			}
		}
		unloadable := l.Radiance.UnloadableLoRAs(ctx)
		for n := range items {
			items[n].Unloadable = unloadable[items[n].ID]
		}
	}
	if in.Kind == "styles" {
		markCustomised(items)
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
	collection
	ID string `json:"-" path:"id"`
}

// owner is who holds a record the account may read, or change where change is set.
func (l library) owner(ctx context.Context, a accounts.Account, ref recordRef, change bool) (int64, error) {
	owner, ok := l.scope(ref.Kind, a)
	if !ok || change && owner == 0 && a.Role != accounts.Administrator {
		return 0, accounts.ErrForbidden
	}
	if ref.Kind == records.ModelKind {
		return owner, plugin.Missing(l.Store.Accounts.CheckModel(ctx, a, ref.ID), records.NotFound)
	}
	return owner, nil
}

func (l library) item(ctx context.Context, a accounts.Account, ref recordRef) (records.Entry, error) {
	owner, err := l.owner(ctx, a, ref, false)
	if err != nil {
		return records.Entry{}, err
	}
	e, err := records.Get(ctx, l.Store, owner, ref.Kind, ref.ID)
	if err == nil && e.Uncensored && !a.Access.Features["uncensoredModels"] {
		err = sql.ErrNoRows
	}
	if err != nil {
		return records.Entry{}, plugin.Missing(err, records.NotFound)
	}
	records.HideVersion(a, &e)
	return e, nil
}

type recordForm struct {
	recordRef
	records.Entry
}

// putItem answers 201 for a new record and 200 for a changed one, so it can't be a plugin.Handle.
func (l library) putItem(w http.ResponseWriter, r *http.Request, a accounts.Account) {
	var form records.Entry
	if !plugin.Decode(w, r, &form) {
		return
	}
	saved, err := l.saveItem(r.Context(), a, recordRef{collection{r.PathValue("kind")}, r.PathValue("id")}, form)
	if plugin.Respond(w, err, records.NotFound) {
		status := 200
		if form.Version == 0 {
			status = 201
		}
		plugin.JSON(w, status, saved)
	}
}

func (l library) saveItem(ctx context.Context, a accounts.Account, ref recordRef, form records.Entry) (records.Entry, error) {
	owner, err := l.owner(ctx, a, ref, true)
	if err != nil {
		return records.Entry{}, err
	}
	form.Owner, form.Kind, form.ID = owner, ref.Kind, ref.ID
	if form.Uncensored && !a.Access.Features["uncensoredModels"] {
		return records.Entry{}, accounts.FeatureError("uncensoredModels")
	}
	if err := validate(&form); err != nil {
		return records.Entry{}, err
	}
	var saved records.Entry
	err = l.Store.Write(ctx, func(tx *sql.Tx) error {
		err := records.KeepVersion(ctx, tx, a, &form)
		if err == nil {
			saved, err = records.Save(ctx, tx, form, a.ID)
		}
		return err
	})
	if err != nil {
		return records.Entry{}, plugin.Missing(err, records.NotFound)
	}
	l.Changed(ctx, core.ItemSaved, saved)
	l.applyBase(ctx, saved)
	records.HideVersion(a, &saved)
	return saved, nil
}

type deletion struct {
	recordRef
	Version string `json:"-" query:"version"`
}

func (l library) deleteItem(ctx context.Context, a accounts.Account, in deletion) (plugin.None, error) {
	kind, id := in.Kind, in.ID
	owner, err := l.owner(ctx, a, in.recordRef, true)
	if err != nil {
		return plugin.None{}, err
	}
	version, err := strconv.ParseInt(in.Version, 10, 64)
	if err != nil || version <= 0 {
		return plugin.None{}, plugin.ToolError{Message: "Provide the record version"}
	}
	err = l.Store.Write(ctx, func(tx *sql.Tx) error {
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
		return plugin.None{}, err
	}
	// A LoRA's file goes with its record, or it would be listed again as an unsaved row.
	if kind == "loras" && owner == 0 && l.Agent != nil {
		err = l.dropFile(ctx, folderFile{Directory: "loras", Name: id + ".safetensors"})
		if missing, ok := errors.AsType[*agent.Error](err); ok && missing.Status == 404 {
			err = nil
		}
	}
	l.Changed(ctx, core.ItemDeleted, records.Entry{Owner: owner, Kind: kind, ID: id, Version: version})
	return plugin.None{}, plugin.DownloadError(err)
}

type modelSummary struct {
	Model json.RawMessage `json:"model"`
	// Name is the record's name, else its card's, else its ID read as words.
	Name string `json:"name"`
	// Uncensored models are listed only to accounts with Uncensored Models access.
	Uncensored bool `json:"uncensored,omitempty"`
	// Named says its ID says it is uncensored, which no mark takes back.
	Named bool `json:"namedUncensored,omitempty"`
}

type modelList struct {
	Data []modelSummary `json:"data"`
}

func (l library) models(ctx context.Context, a accounts.Account, _ plugin.None) (modelList, error) {
	catalogue, err := l.Radiance.Catalogue(ctx, l.Store.Models, a)
	if err != nil {
		return modelList{}, plugin.UpstreamError(err)
	}
	records, err := l.modelRecords(ctx)
	if err != nil {
		return modelList{}, err
	}
	restricted, err := l.Store.Models.RestrictedModels(ctx)
	if err != nil {
		return modelList{}, err
	}
	out := []modelSummary{}
	for _, m := range catalogue {
		// A pool's members are its variants, listed once as the pool, as /api/models lists them.
		if m.Member {
			continue
		}
		out = append(out, modelSummary{Model: m.Card, Name: ModelName(m, records[m.ID].Name), Uncensored: restricted.Has(m.ID), Named: models.NamedUncensored(m.ID)})
	}
	return modelList{out}, nil
}

func (l library) modelRecords(ctx context.Context) (map[string]records.Entry, error) {
	out := map[string]records.Entry{}
	err := l.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+records.SavedFields+" FROM library_items WHERE owner_id=0 AND kind=?", records.ModelKind)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			entry, err := records.ScanSaved(rows)
			if err != nil {
				return err
			}
			out[entry.ID] = entry
		}
		return rows.Err()
	})
	return out, err
}

type modelQuery struct {
	Model string `json:"-" query:"model"`
}

// loraCards are Radiance's cards for a model's LoRAs, as it lists them.
type loraCards struct {
	Object string                       `json:"object"`
	Data   []map[string]json.RawMessage `json:"data"`
}

func (l library) loras(ctx context.Context, a accounts.Account, in modelQuery) (loraCards, error) {
	if err := l.canUseLoras(ctx, a, in.Model); err != nil {
		return loraCards{}, err
	}
	result, err := l.Radiance.LoRAs(ctx, in.Model)
	if err != nil {
		return loraCards{}, loraUpstream(err)
	}
	var list loraCards
	if err := json.Unmarshal(result, &list); err != nil {
		return loraCards{}, err
	}
	restricted, err := RestrictedLoRAs(ctx, l.Store, a)
	if err != nil {
		return loraCards{}, plugin.Missing(err, records.NotFound)
	}
	list.Data = slices.DeleteFunc(list.Data, func(d map[string]json.RawMessage) bool {
		var id string
		_ = json.Unmarshal(d["id"], &id)
		return restricted[id]
	})
	return list, nil
}

func loraUpstream(err error) error {
	if upstream, ok := errors.AsType[*radiance.HTTPError](err); ok && upstream.Status == http.StatusConflict {
		return plugin.Refuse(http.StatusConflict, "LoRAs are not available for this model right now")
	}
	return plugin.UpstreamError(err)
}

func (l library) canUseLoras(ctx context.Context, a accounts.Account, model string) error {
	if !a.Access.Features["loras"] {
		return accounts.FeatureError("loras")
	}
	if model == "" {
		return plugin.ToolError{Message: "Choose a model"}
	}
	return plugin.Missing(l.Store.Accounts.CheckModel(ctx, a, model), records.NotFound)
}
