package httpapi

import (
	"encoding/json"
	"log/slog"
	"math"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// ready answers whether Studio can do its work, which needs its data folder writable.
func (a API) ready(w http.ResponseWriter, r *http.Request) {
	if err := a.Media.Writable(); err != nil {
		slog.Warn("Studio's data folder is not writable", "error", err)
		plugin.Problem(w, http.StatusServiceUnavailable, "Studio cannot write to its data folder")
		return
	}
	plugin.JSON(w, 200, map[string]bool{"ready": true})
}

type serviceDiagnostic struct {
	ID     string `json:"id"`
	State  string `json:"state"`
	Models int    `json:"models"`
	// Resident counts the models Radiance has loaded; Failed those that could not load.
	Resident int         `json:"resident"`
	Failed   int         `json:"failed"`
	Queued   int         `json:"queued"`
	Running  int         `json:"running"`
	Usage    *cloudUsage `json:"usage,omitempty"`
}

// servicesStatus fills the Status button: what Radiance serves by kind, the account's work on each
// and, with the Cloud plugin, its daily usage.
func (a API) servicesStatus(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ctx := r.Context()
	load, err := a.DB.QueueLoad(ctx, session.Account.ID)
	if !lookup(w, err) {
		return
	}
	models, err := a.Radiance.Catalogue(ctx, a.DB, session.Account)
	rows := []serviceDiagnostic{{ID: "images"}, {ID: "videos"}, {ID: "text"}, {ID: "cloud", State: "disabled"}}
	for _, model := range models {
		for i, serves := range []bool{model.Capabilities.Image, model.Capabilities.Video, model.Capabilities.Chat} {
			if !serves {
				continue
			}
			rows[i].Models++
			switch model.State {
			case "resident":
				rows[i].Resident++
			case "failed":
				rows[i].Failed++
			}
		}
	}
	for i := range 3 {
		switch {
		case err != nil:
			rows[i].State = "offline"
		case rows[i].Models == 0:
			rows[i].State = "unavailable"
		case rows[i].Failed == rows[i].Models:
			rows[i].State = "failed"
		default:
			rows[i].State = "ready"
		}
	}
	rowOf := map[string]int{"image": 0, "video": 1, "cloud.image": 3, "cloud.video": 3}
	for kind, l := range load {
		if row, ok := rowOf[kind]; ok {
			rows[row].Queued += l.Queued
			rows[row].Running += l.Running
		}
	}
	if cloud, ok := a.Plugins["cloud"]; ok && session.Account.Access.Features["cloudModels"] {
		rows[3].State = "configured"
		rows[3].Usage = cloudUsageOf(r, cloud, session.Account)
	}
	plugin.JSON(w, 200, rows)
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
	plugin.JSON(w, 200, struct {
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
			plugin.Problem(w, 400, "Choose a usage period from 1 to 90 days")
			return
		}
	}
	owner, ok := usageOwner(w, r, session)
	if !ok {
		return
	}
	rows, err := a.DB.Usage(r.Context(), owner, days)
	if lookup(w, err) {
		plugin.JSON(w, 200, rows)
	}
}

func (a API) estimate(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct {
		Kind    string          `json:"kind"`
		Model   string          `json:"model"`
		Request json.RawMessage `json:"request"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	if strings.TrimSpace(form.Model) == "" || len(form.Request) == 0 || form.Request[0] != '{' {
		plugin.Problem(w, 400, "Provide a job kind, model and request object")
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
	}{Samples: len(history), Credits: a.Queue.Credits(job)}
	if seconds, ok := expectedSeconds(job.Request, history); ok {
		result.Seconds = &seconds
	}
	plugin.JSON(w, 200, result)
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
		plugin.Problem(w, 403, "Administrator access required")
		return
	}
	version, err := a.DB.SchemaVersions(r.Context())
	if !lookup(w, err) {
		return
	}
	waiting, err := a.DB.UnfinishedCount(r.Context())
	if !lookup(w, err) {
		return
	}
	plugin.JSON(w, 200, map[string]any{"schema": version, "unfinished": waiting})
}

type cloudUsage struct {
	Used     int       `json:"used"`
	Limit    int       `json:"limit"`
	ResetsAt time.Time `json:"resetsAt"`
}

// cloudUsageOf reads the account's daily cloud usage from the Cloud plugin's own usage route. Status
// leaves it out, rather than failing, when the plugin can't answer.
func cloudUsageOf(r *http.Request, cloud plugin.Contribution, a store.Account) *cloudUsage {
	for _, route := range cloud.Routes {
		if route.Method != http.MethodGet || route.Path != "/usage" {
			continue
		}
		w := httptest.NewRecorder()
		route.Handler(w, r, a)
		var usage cloudUsage
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &usage) != nil {
			slog.Warn("read cloud usage for Status", "status", w.Code)
			return nil
		}
		return &usage
	}
	return nil
}

// usageOwner is whose usage to read: the caller's, or for an administrator any account's.
func usageOwner(w http.ResponseWriter, r *http.Request, session auth.Session) (int64, bool) {
	owner := session.Account.ID
	if raw := r.URL.Query().Get("owner"); raw != "" {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || id <= 0 {
			plugin.Problem(w, 400, "Invalid usage owner")
			return 0, false
		}
		if id != owner && session.Account.Role != store.Administrator {
			plugin.Problem(w, 403, "Administrator access required")
			return 0, false
		}
		owner = id
	}
	return owner, true
}
