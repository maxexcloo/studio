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
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func (l library) list(w http.ResponseWriter, r *http.Request, a store.Account) {
	kind := r.PathValue("kind")
	owner, ok := l.scope(kind, a)
	if !ok {
		plugin.Problem(w, http.StatusForbidden, "Library collection unavailable")
		return
	}
	limit := 100
	if text := r.URL.Query().Get("limit"); text != "" {
		n, err := strconv.Atoi(text)
		if err != nil || n < 1 || n > 100 {
			plugin.Problem(w, http.StatusBadRequest, "Choose a limit from 1 to 100")
			return
		}
		limit = n
	}
	query, after := r.URL.Query().Get("q"), r.URL.Query().Get("after")
	items, err := entries(r.Context(), l.Store, owner, kind, query, after, a, limit+1)
	if !plugin.Respond(w, err, notFound) {
		return
	}
	if kind == "loras" {
		if items, err = l.withInstalled(r.Context(), items, query, after); !plugin.Respond(w, err, notFound) {
			return
		}
		if l.Enabled("civitai") && !plugin.Respond(w, l.withLatest(r.Context(), items), notFound) {
			return
		}
		unloadable := l.Radiance.UnloadableLoRAs(r.Context())
		for n := range items {
			items[n].Unloadable = unloadable[items[n].ID]
		}
	}
	if kind == "styles" {
		markCustomised(items)
	}
	cursor := ""
	if len(items) > limit {
		items = items[:limit]
		cursor = items[limit-1].ID
	}
	plugin.JSON(w, 200, map[string]any{"items": items, "nextCursor": cursor})
}

// recordRef is a route's record: its collection and ID.
type recordRef struct {
	collection
	ID string `json:"-" path:"id"`
}

// owner is who holds a record the account may read, or change where change is set.
func (l library) owner(ctx context.Context, a store.Account, ref recordRef, change bool) (int64, error) {
	owner, ok := l.scope(ref.Kind, a)
	if !ok || change && owner == 0 && a.Role != store.Administrator {
		return 0, store.ErrForbidden
	}
	if ref.Kind == modelKind {
		return owner, plugin.Missing(l.Store.CheckModel(ctx, a, ref.ID), notFound)
	}
	return owner, nil
}

func (l library) item(ctx context.Context, a store.Account, ref recordRef) (Entry, error) {
	owner, err := l.owner(ctx, a, ref, false)
	if err != nil {
		return Entry{}, err
	}
	e, err := get(ctx, l.Store, owner, ref.Kind, ref.ID)
	if err == nil && e.Uncensored && !a.Access.Features["uncensoredModels"] {
		err = sql.ErrNoRows
	}
	if err != nil {
		return Entry{}, plugin.Missing(err, notFound)
	}
	return e, nil
}

// putItem answers 201 for a new record and 200 for a changed one, so it can't be a plugin.Handle.
func (l library) putItem(w http.ResponseWriter, r *http.Request, a store.Account) {
	var form Entry
	if !plugin.Decode(w, r, &form) {
		return
	}
	saved, err := l.saveItem(r.Context(), a, recordRef{collection{r.PathValue("kind")}, r.PathValue("id")}, form)
	if plugin.Respond(w, err, notFound) {
		status := 200
		if form.Version == 0 {
			status = 201
		}
		plugin.JSON(w, status, saved)
	}
}

func (l library) saveItem(ctx context.Context, a store.Account, ref recordRef, form Entry) (Entry, error) {
	owner, err := l.owner(ctx, a, ref, true)
	if err != nil {
		return Entry{}, err
	}
	form.Owner, form.Kind, form.ID = owner, ref.Kind, ref.ID
	if form.Uncensored && !a.Access.Features["uncensoredModels"] {
		return Entry{}, store.FeatureError("uncensoredModels")
	}
	if err := validate(&form); err != nil {
		return Entry{}, err
	}
	var saved Entry
	err = l.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		saved, err = save(ctx, tx, form, a.ID)
		return err
	})
	if err != nil {
		return Entry{}, plugin.Missing(err, notFound)
	}
	l.changed(ctx, "item.saved", saved)
	l.applyBase(ctx, saved)
	return saved, nil
}

type deletion struct {
	recordRef
	Version string `json:"-" query:"version"`
}

func (l library) deleteItem(ctx context.Context, a store.Account, in deletion) (plugin.None, error) {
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
			return errConflict
		}
		if err == nil && owner == 0 && kind == modelKind {
			_, err = tx.ExecContext(ctx, "DELETE FROM restricted_models WHERE model=?", id)
		}
		return err
	})
	if err != nil {
		return plugin.None{}, err
	}
	// A LoRA's file goes with its record, or it would be listed again as an unsaved row.
	if kind == "loras" && owner == 0 && l.Agent != nil {
		err = l.dropFile(ctx, "loras", id+".safetensors")
		if missing, ok := errors.AsType[*agent.Error](err); ok && missing.Status == 404 {
			err = nil
		}
	}
	l.changed(ctx, "item.deleted", Entry{Owner: owner, Kind: kind, ID: id, Version: version})
	return plugin.None{}, plugin.DownloadError(err)
}

func (l library) models(w http.ResponseWriter, r *http.Request, a store.Account) {
	models, err := l.Radiance.Catalogue(r.Context(), l.Store, a)
	if err != nil {
		plugin.Upstream(w, err)
		return
	}
	records, err := l.modelRecords(r.Context())
	if !plugin.Respond(w, err, notFound) {
		return
	}
	type summary struct {
		Model json.RawMessage `json:"model"`
		// Name is the record's name, else its card's, else its ID read as words.
		Name string `json:"name"`
		// Uncensored models are listed only to accounts with Uncensored Models access.
		Uncensored bool `json:"uncensored,omitempty"`
	}
	restricted, err := l.Store.RestrictedModels(r.Context())
	if !plugin.Respond(w, err, notFound) {
		return
	}
	out := []summary{}
	for _, m := range models {
		// A pool's members are its variants, listed once as the pool, as /api/models lists them.
		if m.Member {
			continue
		}
		out = append(out, summary{Model: m.Card, Name: ModelName(m, records[m.ID].Name), Uncensored: restricted[m.ID]})
	}
	plugin.JSON(w, 200, map[string]any{"data": out})
}

func (l library) modelRecords(ctx context.Context) (map[string]Entry, error) {
	out := map[string]Entry{}
	err := l.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+saved+" FROM library_items WHERE owner_id=0 AND kind=?", modelKind)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			entry, err := scanSaved(rows)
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

func (l library) loras(ctx context.Context, a store.Account, in modelQuery) (loraCards, error) {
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
		return loraCards{}, plugin.Missing(err, notFound)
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

func (l library) canUseLoras(ctx context.Context, a store.Account, model string) error {
	if !a.Access.Features["loras"] {
		return store.FeatureError("loras")
	}
	if model == "" {
		return plugin.ToolError{Message: "Choose a model"}
	}
	return plugin.Missing(l.Store.CheckModel(ctx, a, model), notFound)
}
