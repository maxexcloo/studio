package httpapi

import (
	"net/http"
	"slices"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/store"
)

func (a API) preferences(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ctx, account := r.Context(), session.Account.ID
	if r.Method == "GET" {
		prefs, err := a.DB.Preferences(ctx, account)
		if lookup(w, err) {
			send(w, 200, prefs)
		}
		return
	}
	var form store.Preferences
	if !decode(w, r, &form) {
		return
	}
	for key, value := range form {
		if !slices.Contains([]string{"appearance", "keyboard", "gallery", "composer", "promptHistory", "dream", "taste"}, key) ||
			len(value) > 8192 || key == "promptHistory" && string(value) != "true" && string(value) != "false" && string(value) != "null" {
			problem(w, 400, "Invalid account preference")
			return
		}
	}
	if form == nil {
		form = store.Preferences{}
	}
	prefs, err := a.DB.PatchPreferences(ctx, account, form)
	if lookup(w, err) {
		a.Events.Publish(account, "preferences.changed", prefs)
		send(w, 200, prefs)
	}
}

func (a API) sessions(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ctx, account := r.Context(), session.Account.ID
	if r.Method == "GET" {
		list, err := a.DB.SessionDevices(ctx, account, session.Key)
		if lookup(w, err) {
			send(w, 200, list)
		}
		return
	}
	key := r.PathValue("id")
	hash, err := a.DB.RevokeSessionDevice(ctx, account, key)
	if lookup(w, err) {
		a.Events.Disconnect(hash)
		a.Events.Publish(account, "session.revoked", map[string]string{"id": key})
		w.WriteHeader(204)
	}
}

func (a API) prompts(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ctx, account := r.Context(), session.Account.ID
	switch r.Method {
	case "GET":
		q := r.URL.Query().Get("q")
		if len(q) > 512 {
			problem(w, 400, "Prompt search is too long")
			return
		}
		rows, err := a.DB.Prompts(ctx, account, q)
		if lookup(w, err) {
			send(w, 200, rows)
		}
	case "PATCH":
		n, ok := id(w, r)
		if !ok {
			return
		}
		var form struct {
			Pinned bool `json:"pinned"`
		}
		if !decode(w, r, &form) {
			return
		}
		record, err := a.DB.PinPrompt(ctx, account, n, form.Pinned)
		if lookup(w, err) {
			a.Events.Publish(account, "prompt.changed", record)
			send(w, 200, record)
		}
	case "DELETE":
		var err error
		if r.PathValue("id") != "" {
			n, ok := id(w, r)
			if !ok {
				return
			}
			err = a.DB.ForgetPrompt(ctx, account, n)
		} else {
			err = a.DB.ClearPrompts(ctx, account)
		}
		if lookup(w, err) {
			a.Events.Publish(account, "prompt.removed", struct {
				ID string `json:"id,omitempty"`
			}{r.PathValue("id")})
			w.WriteHeader(204)
		}
	}
}

func (a API) deploymentSettings(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		problem(w, 403, "Administrator access required")
		return
	}
	names := make([]string, 0, len(a.Plugins))
	for name := range a.Plugins {
		names = append(names, name)
	}
	slices.Sort(names)
	send(w, 200, struct {
		URL        string   `json:"publicUrl"`
		Plugins    []string `json:"plugins"`
		SingleUser bool     `json:"singleUser"`
	}{
		a.PublicURL, names, session.Account.Local})
}
