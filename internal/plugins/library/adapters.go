package library

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func (l library) adapterInfo(w http.ResponseWriter, r *http.Request, a store.Account) {
	name := r.URL.Query().Get("id")
	model := r.URL.Query().Get("model")
	if name == "" || len(name) > 256 {
		plugin.Problem(w, 400, "Choose an adapter")
		return
	}
	ctx := r.Context()
	if !l.canUseLoras(w, ctx, a, model) {
		return
	}
	record, err := get(ctx, l.Store, 0, "loras", name)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		respond(w, err)
		return
	}
	var detail *Entry
	if err == nil {
		if record.Uncensored && !a.Access.Features["uncensoredModels"] {
			respond(w, sql.ErrNoRows)
			return
		}
		detail = &record
	}
	raw, err := l.Radiance.LoRAs(ctx, model)
	if err != nil {
		plugin.Upstream(w, err)
		return
	}
	var list struct {
		Data []struct{ ID string }
	}
	if !respond(w, json.Unmarshal(raw, &list)) {
		return
	}
	active := false
	for _, available := range list.Data {
		if available.ID == name {
			active = true
			break
		}
	}
	_, configured := l.adapterPaths[name]
	plugin.JSON(w, 200, map[string]any{"id": name, "catalogue": detail, "available": active, "managed": configured})
}

func (l library) changeAdapter(w http.ResponseWriter, r *http.Request, a store.Account) {
	if a.Role != store.Administrator || !a.Access.Features["loras"] {
		respond(w, store.ErrForbidden)
		return
	}
	var form struct {
		ID string `json:"id"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	path, ok := l.adapterPaths[form.ID]
	if !ok {
		plugin.Problem(w, 404, "This adapter is not managed by Studio")
		return
	}
	ctx := r.Context()
	result, err := l.Radiance.SetAdapter(ctx, form.ID, path, r.Method == http.MethodPost)
	if err != nil {
		plugin.Upstream(w, err)
		return
	}
	if accounts, err := l.Store.AccessRecipients(ctx, 0, "*"); err == nil {
		for _, id := range accounts {
			l.Publish(id, "adapter.changed", result)
		}
	}
	plugin.JSON(w, 200, result)
}

func (l library) previewAdapter(w http.ResponseWriter, r *http.Request, a store.Account) {
	var form struct {
		ID     string   `json:"id"`
		Model  string   `json:"model"`
		Prompt string   `json:"prompt"`
		Weight *float64 `json:"weight,omitempty"`
	}
	if !plugin.Decode(w, r, &form) || !l.canUseLoras(w, r.Context(), a, form.Model) {
		return
	}
	if form.ID == "" || len(form.ID) > 256 || strings.TrimSpace(form.Prompt) == "" || len(form.Prompt) > 16384 {
		plugin.Problem(w, 400, "Choose an adapter and provide a preview prompt")
		return
	}
	if l.Queue == nil {
		plugin.Problem(w, 503, "The generation queue is unavailable")
		return
	}
	ctx := r.Context()
	record, err := get(ctx, l.Store, 0, "loras", form.ID)
	if err == nil && record.Uncensored && !a.Access.Features["uncensoredModels"] {
		respond(w, sql.ErrNoRows)
		return
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		respond(w, err)
		return
	}
	weight := 1.0
	if form.Weight != nil {
		weight = *form.Weight
	}
	loras := []map[string]any{{"name": form.ID, "weight": weight}}
	check, _ := json.Marshal(map[string]any{"model": form.Model, "loras": loras})
	if _, err := l.Radiance.ValidateLoRAs(ctx, check); err != nil {
		plugin.Upstream(w, err)
		return
	}
	data, _ := json.Marshal(map[string]any{"prompt": form.Prompt, "loras": loras, "n": 1})
	job, err := l.Queue.Admit(ctx, a, store.Job{Kind: "image", Model: form.Model, Request: data})
	if respond(w, err) {
		plugin.JSON(w, 202, job)
	}
}
