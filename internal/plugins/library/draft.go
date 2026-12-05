package library

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func (l library) draftProfile(w http.ResponseWriter, r *http.Request, a store.Account) {
	if a.Role != store.Administrator {
		respond(w, store.ErrForbidden)
		return
	}
	var form struct {
		Model string `json:"model"`
		Kind  string `json:"kind"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	ctx := r.Context()
	source, err := get(ctx, l.Store, 0, "profiles", r.PathValue("id"))
	if !respond(w, err) {
		return
	}
	if source.Uncensored && !a.Access.Features["uncensoredModels"] {
		respond(w, sql.ErrNoRows)
		return
	}
	models, err := l.Radiance.Catalogue(ctx, l.Store, a)
	if err != nil {
		plugin.Upstream(w, err)
		return
	}
	compatible := false
	for _, model := range models {
		if model.ID == form.Model {
			compatible = (form.Kind == "image" && model.Capabilities.Image) ||
				(form.Kind == "video" && model.Capabilities.Video) || (form.Kind == "chat" && model.Capabilities.Chat)
			break
		}
	}
	if !compatible {
		plugin.Problem(w, 400, "Choose an advertised Radiance model and compatible kind")
		return
	}

	entry, err := get(ctx, l.Store, 0, modelKind, form.Model)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		respond(w, err)
		return
	}
	data := map[string]json.RawMessage{}
	if err == nil {
		if !respond(w, json.Unmarshal(entry.Data, &data)) {
			return
		}
	}
	if data == nil {
		data = map[string]json.RawMessage{}
	}
	data["kind"], _ = json.Marshal(form.Kind)
	data["profile"], _ = json.Marshal(source.ID)
	entry.Kind, entry.ID = modelKind, form.Model
	entry.Name, entry.Description = source.Name, source.Description
	entry.Uncensored = entry.Uncensored || source.Uncensored
	entry.Data, err = json.Marshal(data)
	if respond(w, err) {
		l.submitProposal(w, r, a, entry)
	}
}
