package httpapi

import (
	"cmp"
	"context"
	"log/slog"
	"math"
	"net/http"
	"runtime"
	"slices"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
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
	// Resident counts the models Radiance has loaded; Failed those that could not load; Loading
	// those it is loading now.
	Resident int `json:"resident"`
	Failed   int `json:"failed"`
	Loading  int `json:"loading"`
	Queued   int `json:"queued"`
	Running  int `json:"running"`
	// Paused is an administrator's pause on the service: Studio sends it nothing new.
	Paused bool        `json:"paused,omitempty"`
	Usage  *cloudUsage `json:"usage,omitempty"`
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
			case "loading":
				rows[i].Loading++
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
	holds, err := a.DB.ServiceHolds(ctx)
	if !lookup(w, err) {
		return
	}
	for i := range rows {
		rows[i].Paused = slices.Contains(holds, serviceKinds[rows[i].ID])
	}
	if cloud, ok := a.Plugins["cloud"]; ok && session.Account.Access.Features["cloudModels"] {
		rows[3].State = "configured"
		rows[3].Usage = cloudUsageOf(ctx, cloud, session.Account)
	}
	plugin.JSON(w, 200, rows)
}

// radianceDiagnostic says whether Radiance answered and which build it runs; an administrator's
// copy adds its fleet: each card's free memory and what each model is doing.
type radianceDiagnostic struct {
	Reachable bool                 `json:"reachable"`
	Version   string               `json:"version,omitempty"`
	Cards     []radiance.FleetCard `json:"cards,omitempty"`
	Models    []fleetDiagnostic    `json:"models,omitempty"`
}

type fleetDiagnostic struct {
	ID       string `json:"id"`
	State    string `json:"state"`
	InFlight int    `json:"inFlight,omitempty"`
	Waiting  int    `json:"waiting,omitempty"`
}

func (a API) diagnostics(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ctx := r.Context()
	state, err := a.DB.QueueState(ctx, session.Account.ID)
	if !lookup(w, err) {
		return
	}
	admin := session.Account.Role == store.Administrator
	var heap uint64
	if admin {
		var stats runtime.MemStats
		runtime.ReadMemStats(&stats)
		heap = stats.HeapAlloc
	}
	var engine radianceDiagnostic
	if version, err := a.Radiance.Version(ctx); err == nil {
		engine.Reachable, engine.Version = true, version
		if admin {
			// A fleet Radiance can't report now is left out of the copy.
			if fleet, err := a.Radiance.FleetLoad(ctx); err == nil {
				engine.Cards = fleet.Cards
				for _, m := range fleet.Models {
					if !m.Adapter {
						engine.Models = append(engine.Models, fleetDiagnostic{m.ID, m.State, m.InFlight, m.Waiting})
					}
				}
			}
		}
	}
	plugin.JSON(w, 200, struct {
		Queue     store.QueueState   `json:"queue"`
		Plugins   []string           `json:"plugins"`
		Radiance  radianceDiagnostic `json:"radiance"`
		HeapBytes uint64             `json:"heapBytes,omitempty"`
	}{state, a.pluginNames, engine, heap})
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

// stats answers what the account has made, its days counted in the browser's time zone.
func (a API) stats(w http.ResponseWriter, r *http.Request, session auth.Session) {
	zone, err := time.LoadLocation(cmp.Or(r.URL.Query().Get("timeZone"), "UTC"))
	if err != nil {
		plugin.Problem(w, 400, "Choose a time zone")
		return
	}
	stats, err := a.DB.Stats(r.Context(), session.Account.ID, zone)
	if lookup(w, err) {
		plugin.JSON(w, 200, stats)
	}
}

func (a API) estimate(w http.ResponseWriter, r *http.Request, session auth.Session) {
	job, repeat, ok := jobInput(w, r)
	if !ok {
		return
	}
	job, err := a.Queue.Prepare(r.Context(), session.Account, job)
	if !lookup(w, err) {
		return
	}
	history, err := a.DB.RecentTimings(r.Context(), session.Account.ID, job.Kind, job.Provider, job.Model)
	if !lookup(w, err) {
		return
	}
	result := struct {
		Seconds *float64 `json:"seconds,omitempty"`
		// Wait is how long the account's work ahead of the job is expected to run.
		Wait    float64 `json:"wait,omitempty"`
		Samples int     `json:"samples"`
		Credits int     `json:"credits,omitempty"`
	}{Samples: len(history), Credits: a.Queue.Credits(job) * repeat}
	if seconds, ok := store.ExpectedSeconds(job.Request, history); ok {
		result.Seconds = &seconds
	}
	// Cloud work runs beside the rest; local work waits behind what is running or queued.
	if job.Provider != store.ProviderCloud {
		if result.Wait, err = a.wait(r.Context(), session.Account.ID); !lookup(w, err) {
			return
		}
	}
	plugin.JSON(w, 200, result)
}

// wait totals the expected run time of the account's running and waiting local work whose time is
// known. Dream's waiting work runs after a person's, so it is left out.
func (a API) wait(ctx context.Context, account int64) (float64, error) {
	ahead, err := a.DB.ListJobs(ctx, account, 0, math.MaxInt64, 25, "running")
	if err != nil {
		return 0, err
	}
	waiting, err := a.DB.Waiting(ctx, account)
	if err != nil {
		return 0, err
	}
	total := 0.0
	for _, job := range append(ahead, slices.DeleteFunc(waiting, store.Job.Background)...) {
		if job.Provider == store.ProviderCloud {
			continue
		}
		history, err := a.DB.RecentTimings(ctx, account, job.Kind, job.Provider, job.Model)
		if err != nil {
			return 0, err
		}
		if seconds, ok := store.ExpectedSeconds(job.Request, history); ok {
			total += seconds
		}
	}
	return math.Round(total), nil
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

// cloudUsageOf reads the account's daily cloud usage from the Cloud plugin. Status leaves it out,
// rather than failing, when the plugin can't answer.
func cloudUsageOf(ctx context.Context, cloud plugin.Contribution, a store.Account) *cloudUsage {
	if cloud.Cloud == nil || cloud.Cloud.Usage == nil {
		return nil
	}
	used, limit, err := cloud.Cloud.Usage(ctx, a.ID)
	if err != nil {
		slog.Warn("read cloud usage for Status", "error", err)
		return nil
	}
	return &cloudUsage{
		Used:     used,
		Limit:    limit,
		ResetsAt: time.Now().UTC().Truncate(24 * time.Hour).Add(24 * time.Hour),
	}
}

// usageOwner is whose usage to read: the caller's, or for an administrator any account's or, with no
// owner named, every account's (0).
func usageOwner(w http.ResponseWriter, r *http.Request, session auth.Session) (int64, bool) {
	owner := session.Account.ID
	if session.Account.Role == store.Administrator {
		owner = 0
	}
	if raw := r.URL.Query().Get("owner"); raw != "" {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || id <= 0 {
			plugin.Problem(w, 400, "Invalid usage owner")
			return 0, false
		}
		if id != session.Account.ID && session.Account.Role != store.Administrator {
			plugin.Problem(w, 403, "Administrator access required")
			return 0, false
		}
		owner = id
	}
	return owner, true
}
