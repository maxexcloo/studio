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

func (l library) item(w http.ResponseWriter, r *http.Request, a store.Account) {
	kind, id := r.PathValue("kind"), r.PathValue("id")
	owner, ok := l.scope(kind, a)
	if !ok || (r.Method != http.MethodGet && r.Method != http.MethodHead && owner == 0 && a.Role != store.Administrator) {
		plugin.Respond(w, store.ErrForbidden, notFound)
		return
	}
	ctx := r.Context()
	if kind == modelKind && !plugin.Respond(w, l.Store.CheckModel(ctx, a, id), notFound) {
		return
	}
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		e, err := get(ctx, l.Store, owner, kind, id)
		if err == nil && e.Uncensored && !a.Access.Features["uncensoredModels"] {
			err = sql.ErrNoRows
		}
		if plugin.Respond(w, err, notFound) {
			plugin.JSON(w, 200, e)
		}
	case http.MethodPut:
		var form Entry
		if !plugin.Decode(w, r, &form) {
			return
		}
		form.Owner, form.Kind, form.ID = owner, kind, id
		if form.Uncensored && !a.Access.Features["uncensoredModels"] {
			plugin.Respond(w, store.FeatureError("uncensoredModels"), notFound)
			return
		}
		if !plugin.Respond(w, validate(&form), notFound) {
			return
		}
		var saved Entry
		err := l.Store.Write(ctx, func(tx *sql.Tx) error {
			var err error
			saved, err = save(ctx, tx, form, a.ID)
			return err
		})
		if plugin.Respond(w, err, notFound) {
			l.changed(ctx, "item.saved", saved)
			l.applyBase(ctx, saved)
			status := 200
			if form.Version == 0 {
				status = 201
			}
			plugin.JSON(w, status, saved)
		}
	case http.MethodDelete:
		version, err := strconv.ParseInt(r.URL.Query().Get("version"), 10, 64)
		if err != nil || version <= 0 {
			plugin.Problem(w, 400, "Provide the record version")
			return
		}
		e := Entry{Owner: owner, Kind: kind, ID: id, Version: version}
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
		if !plugin.Respond(w, err, notFound) {
			return
		}
		// A LoRA's file goes with its record, or it would be listed again as an unsaved row.
		if kind == "loras" && owner == 0 && l.Agent != nil {
			err = l.dropFile(ctx, "loras", id+".safetensors")
			if missing, ok := errors.AsType[*agent.Error](err); ok && missing.Status == 404 {
				err = nil
			}
		}
		l.changed(ctx, "item.deleted", e)
		if err != nil {
			plugin.DownloadFailed(w, err)
			return
		}
		w.WriteHeader(204)
	}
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

func (l library) loras(w http.ResponseWriter, r *http.Request, a store.Account) {
	model := r.URL.Query().Get("model")
	if !l.canUseLoras(w, r.Context(), a, model) {
		return
	}
	result, err := l.Radiance.LoRAs(r.Context(), model)
	if err != nil {
		loraUpstream(w, err)
		return
	}
	var list struct {
		Object string                       `json:"object"`
		Data   []map[string]json.RawMessage `json:"data"`
	}
	if !plugin.Respond(w, json.Unmarshal(result, &list), notFound) {
		return
	}
	restricted, err := RestrictedLoRAs(r.Context(), l.Store, a)
	if !plugin.Respond(w, err, notFound) {
		return
	}
	list.Data = slices.DeleteFunc(list.Data, func(d map[string]json.RawMessage) bool {
		var id string
		_ = json.Unmarshal(d["id"], &id)
		return restricted[id]
	})
	plugin.JSON(w, 200, list)
}

func loraUpstream(w http.ResponseWriter, err error) {
	if upstream, ok := errors.AsType[*radiance.HTTPError](err); ok && upstream.Status == http.StatusConflict {
		plugin.Problem(w, http.StatusConflict, "LoRAs are not available for this model right now")
		return
	}
	plugin.Upstream(w, err)
}

func (l library) canUseLoras(w http.ResponseWriter, ctx context.Context, a store.Account, model string) bool {
	if !a.Access.Features["loras"] {
		plugin.Respond(w, store.FeatureError("loras"), notFound)
		return false
	}
	if model == "" {
		plugin.Problem(w, 400, "Choose a model")
		return false
	}
	return plugin.Respond(w, l.Store.CheckModel(ctx, a, model), notFound)
}
