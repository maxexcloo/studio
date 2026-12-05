package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func (l library) list(w http.ResponseWriter, r *http.Request, a store.Account) {
	kind := r.PathValue("kind")
	owner, ok := scope(kind, a)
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
	items, err := entries(r.Context(), l.Store, owner, kind, r.URL.Query().Get("q"), r.URL.Query().Get("after"), a, limit+1)
	if !respond(w, err) {
		return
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
	owner, ok := scope(kind, a)
	if !ok || (r.Method != http.MethodGet && r.Method != http.MethodHead && owner == 0 && a.Role != store.Administrator) {
		respond(w, store.ErrForbidden)
		return
	}
	ctx := r.Context()
	if kind == modelKind && !respond(w, l.Store.CheckModel(ctx, a, id)) {
		return
	}
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		e, err := get(ctx, l.Store, owner, kind, id)
		if err == nil && e.Uncensored && !a.Access.Features["uncensoredModels"] {
			err = sql.ErrNoRows
		}
		if respond(w, err) {
			plugin.JSON(w, 200, e)
		}
	case http.MethodPut:
		var form Entry
		if !plugin.Decode(w, r, &form) {
			return
		}
		form.Owner, form.Kind, form.ID = owner, kind, id
		if form.Uncensored && !a.Access.Features["uncensoredModels"] {
			respond(w, store.ErrForbidden)
			return
		}
		if !respond(w, validate(ctx, l.Store, &form)) {
			return
		}
		var saved Entry
		err := l.Store.Write(ctx, func(tx *sql.Tx) error {
			var err error
			saved, err = save(ctx, tx, form)
			return err
		})
		if respond(w, err) {
			l.changed(ctx, "item.saved", saved)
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
			return err
		})
		if respond(w, err) {
			l.changed(ctx, "item.deleted", e)
			w.WriteHeader(204)
		}
	}
}

func (l library) models(w http.ResponseWriter, r *http.Request, a store.Account) {
	models, err := l.Radiance.Catalogue(r.Context(), l.Store, a)
	if err != nil {
		upstream(w, err)
		return
	}
	records, err := l.modelRecords(r.Context())
	if !respond(w, err) {
		return
	}
	presets, err := l.modelPresets(r.Context(), a)
	if !respond(w, err) {
		return
	}
	type summary struct {
		Model   json.RawMessage `json:"model"`
		Preset  *Entry          `json:"preset,omitempty"`
		Presets []Entry         `json:"presets,omitempty"`
	}
	out := []summary{}
	for _, m := range models {
		row := summary{Model: m.Card, Presets: presets[m.ID]}
		if preset, ok := records[m.ID]; ok {
			if preset.Uncensored && !a.Access.Features["uncensoredModels"] {
				continue
			}
			row.Preset = &preset
		}
		out = append(out, row)
	}
	plugin.JSON(w, 200, map[string]any{"data": out})
}

func (l library) modelRecords(ctx context.Context) (map[string]Entry, error) {
	out := map[string]Entry{}
	err := l.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+fields+" FROM library_items WHERE owner_id=0 AND kind=?", modelKind)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			entry, err := scan(rows)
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
	ctx := r.Context()
	result, err := l.Radiance.LoRAs(ctx, model)
	if err != nil {
		upstream(w, err)
		return
	}
	var list struct {
		Object string                       `json:"object"`
		Data   []map[string]json.RawMessage `json:"data"`
	}
	if !respond(w, json.Unmarshal(result, &list)) {
		return
	}
	// Each adapter carries the base model family its catalogue entry names, where one does.
	families := map[string]string{}
	err = l.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id,data->>'family' FROM library_items WHERE owner_id=0 AND kind='loras'
			AND data->>'family'<>'' AND (uncensored=0 OR ?)`, a.Access.Features["uncensoredModels"])
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id, family string
			if err := rows.Scan(&id, &family); err != nil {
				return err
			}
			families[id] = family
		}
		return rows.Err()
	})
	if !respond(w, err) {
		return
	}
	for _, adapter := range list.Data {
		var id string
		_ = json.Unmarshal(adapter["id"], &id)
		if family, ok := families[id]; ok {
			adapter["family"], _ = json.Marshal(family)
		}
	}
	plugin.JSON(w, 200, list)
}

func (l library) validateLoras(w http.ResponseWriter, r *http.Request, a store.Account) {
	var form struct {
		Model string          `json:"model"`
		LoRAs json.RawMessage `json:"loras"`
	}
	if !plugin.Decode(w, r, &form) || !l.canUseLoras(w, r.Context(), a, form.Model) {
		return
	}
	if len(form.LoRAs) == 0 {
		plugin.Problem(w, 400, "Provide the adapters to validate")
		return
	}
	body, err := json.Marshal(form)
	if !respond(w, err) {
		return
	}
	result, err := l.Radiance.ValidateLoRAs(r.Context(), body)
	if err != nil {
		upstream(w, err)
		return
	}
	plugin.JSON(w, 200, result)
}

func (l library) canUseLoras(w http.ResponseWriter, ctx context.Context, a store.Account, model string) bool {
	if !a.Access.Features["loras"] {
		respond(w, store.ErrForbidden)
		return false
	}
	if model == "" {
		plugin.Problem(w, 400, "Choose a model")
		return false
	}
	return respond(w, l.Store.CheckModel(ctx, a, model))
}

func upstream(w http.ResponseWriter, err error) {
	var response *radiance.HTTPError
	if errors.As(err, &response) && response.Status >= 400 && response.Status < 500 {
		plugin.Problem(w, response.Status, response.Message)
		return
	}
	plugin.Problem(w, 502, "Radiance could not complete the request")
}

func (l library) modelPresets(ctx context.Context, a store.Account) (map[string][]Entry, error) {
	out := map[string][]Entry{}
	err := l.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+fields+` FROM library_items
			WHERE ((owner_id=0 AND kind='shared-presets') OR (owner_id=? AND kind='presets'))
			AND (uncensored=0 OR ?) ORDER BY owner_id,id`, a.ID, a.Access.Features["uncensoredModels"])
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			e, err := scan(rows)
			if err != nil {
				return err
			}
			var info struct{ Model string }
			if err := json.Unmarshal(e.Data, &info); err != nil {
				return err
			}
			if info.Model != "" {
				out[info.Model] = append(out[info.Model], e)
			}
		}
		return rows.Err()
	})
	return out, err
}
