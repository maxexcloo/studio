package httpapi

import (
	"net/http"
	"runtime"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/store"
)

func (a API) ready(w http.ResponseWriter, r *http.Request) {
	send(w, 200, map[string]bool{"ready": true})
}

type serviceDiagnostic struct {
	ID     string `json:"id"`
	State  string `json:"state"`
	Models int    `json:"models"`
}

func (a API) servicesStatus(w http.ResponseWriter, r *http.Request, session auth.Session) {
	models, err := a.Radiance.Catalogue(r.Context(), a.DB, session.Account)
	rows := []serviceDiagnostic{{ID: "images"}, {ID: "videos"}, {ID: "text"}, {ID: "cloud", State: "disabled"}}
	for _, model := range models {
		if model.Capabilities.Image {
			rows[0].Models++
		}
		if model.Capabilities.Video {
			rows[1].Models++
		}
		if model.Capabilities.Chat {
			rows[2].Models++
		}
	}
	for i := range 3 {
		if err != nil {
			rows[i].State = "offline"
		} else if rows[i].Models == 0 {
			rows[i].State = "unavailable"
		} else {
			rows[i].State = "ready"
		}
	}
	if _, ok := a.Plugins["cloud"]; ok && session.Account.Access.Features["cloudModels"] {
		rows[3].State = "configured"
	}
	send(w, 200, rows)
}

func (a API) diagnostics(w http.ResponseWriter, r *http.Request, session auth.Session) {
	state, err := a.DB.QueueState(r.Context(), session.Account.ID)
	if !lookup(w, err) {
		return
	}
	var stats runtime.MemStats
	runtime.ReadMemStats(&stats)
	names := make([]string, 0, len(a.Plugins))
	for name := range a.Plugins {
		names = append(names, name)
	}
	slices.Sort(names)
	send(w, 200, struct {
		Queue     store.QueueState `json:"queue"`
		Plugins   []string         `json:"plugins"`
		HeapBytes uint64           `json:"heapBytes"`
	}{state, names, stats.HeapAlloc})
}

func (a API) usage(w http.ResponseWriter, r *http.Request, session auth.Session) {
	days := 30
	if raw := r.URL.Query().Get("days"); raw != "" {
		var err error
		days, err = strconv.Atoi(raw)
		if err != nil || days < 1 || days > 90 {
			problem(w, 400, "Choose a usage period from 1 to 90 days")
			return
		}
	}
	owner, ok := galleryOwner(w, r, session)
	if !ok {
		return
	}
	rows, err := a.DB.Usage(r.Context(), owner, days)
	if lookup(w, err) {
		send(w, 200, rows)
	}
}

func (a API) estimate(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct {
		Model string `json:"model"`
		Kind  string `json:"kind"`
	}
	if !decode(w, r, &form) {
		return
	}
	if strings.TrimSpace(form.Model) == "" || !slices.Contains([]string{"image", "video", "cloud.image", "cloud.video"}, form.Kind) {
		problem(w, 400, "Choose a generation model and job kind")
		return
	}
	if !jobResult(w, a.DB.CheckModel(r.Context(), session.Account, form.Model)) {
		return
	}
	timing, err := a.DB.Timing(r.Context(), session.Account.ID, form.Kind, form.Model)
	if lookup(w, err) {
		send(w, 200, timing)
	}
}

func (a API) maintenance(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		problem(w, 403, "Administrator access required")
		return
	}
	version, err := a.DB.SchemaVersions(r.Context())
	if !lookup(w, err) {
		return
	}
	waiting, err := a.DB.Unfinished(r.Context())
	if !lookup(w, err) {
		return
	}
	send(w, 200, map[string]any{"schema": version, "unfinished": len(waiting)})
}
