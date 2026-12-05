package httpapi

import (
	"encoding/json"
	"math"
	"net/http"
	"runtime"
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
	var heap uint64
	if session.Account.Role == store.Administrator {
		var stats runtime.MemStats
		runtime.ReadMemStats(&stats)
		heap = stats.HeapAlloc
	}
	send(w, 200, struct {
		Queue     store.QueueState `json:"queue"`
		Plugins   []string         `json:"plugins"`
		HeapBytes uint64           `json:"heapBytes,omitempty"`
	}{state, a.pluginNames, heap})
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
		Kind    string          `json:"kind"`
		Model   string          `json:"model"`
		Request json.RawMessage `json:"request"`
	}
	if !decode(w, r, &form) {
		return
	}
	if strings.TrimSpace(form.Model) == "" || len(form.Request) == 0 || form.Request[0] != '{' {
		problem(w, 400, "Provide a job kind, model and request object")
		return
	}
	job, err := a.Queue.Prepare(r.Context(), session.Account, store.Job{Kind: form.Kind, Model: form.Model, Request: form.Request})
	if !jobResult(w, err) {
		return
	}
	history, err := a.DB.RecentTimings(r.Context(), session.Account.ID, form.Kind, form.Model)
	if !lookup(w, err) {
		return
	}
	result := struct {
		Seconds *float64 `json:"seconds,omitempty"`
		Samples int      `json:"samples"`
		Credits int      `json:"credits,omitempty"`
	}{Samples: len(history)}
	if seconds, ok := expectedSeconds(job.Request, history); ok {
		result.Seconds = &seconds
	}
	// Each cloud job uses one of the account's daily cloud generations.
	if strings.HasPrefix(form.Kind, "cloud.") {
		result.Credits = 1
	}
	send(w, 200, result)
}

// expectedSeconds averages recent run times, each scaled by how many more steps and seconds of
// video the request asks for. Results are not scaled: a model makes a batch in parallel lanes,
// and Radiance's card does not say how many.
func expectedSeconds(request json.RawMessage, history []store.JobTiming) (float64, bool) {
	want := workload(request)
	total := 0.0
	for _, past := range history {
		ms := float64(past.Milliseconds)
		had := workload(past.Request)
		for key, value := range want {
			if before, ok := had[key]; ok {
				ms *= value / before
			}
		}
		total += ms
	}
	seconds := math.Round(total/float64(len(history))/100) / 10
	return seconds, len(history) > 0 && !math.IsInf(seconds, 0) && !math.IsNaN(seconds)
}

// workload reads the positive, finite work settings a request names.
func workload(raw json.RawMessage) map[string]float64 {
	var request map[string]json.RawMessage
	_ = json.Unmarshal(raw, &request)
	work := map[string]float64{}
	for _, key := range []string{"num_inference_steps", "seconds", "duration"} {
		var value float64
		if json.Unmarshal(request[key], &value) != nil {
			var text string
			_ = json.Unmarshal(request[key], &text)
			value, _ = strconv.ParseFloat(text, 64)
		}
		if value > 0 && !math.IsInf(value, 0) {
			work[key] = value
		}
	}
	return work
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
