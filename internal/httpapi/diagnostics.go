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

	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

type readiness struct {
	Ready bool `json:"ready"`
}

// ready answers whether Studio can do its work, which needs its data folder writable.
func (a API) ready(context.Context, accounts.Account, plugin.None) (readiness, error) {
	if err := a.Media.Writable(); err != nil {
		slog.Warn("Studio's data folder is not writable", "error", err)
		return readiness{}, plugin.Refuse(http.StatusServiceUnavailable, "Studio cannot write to its data folder")
	}
	return readiness{true}, nil
}

type serviceDiagnostic struct {
	ID     string `json:"id"`
	State  string `json:"state"`
	Models int    `json:"models"`
	// Resident counts the models Radiance has loaded; Parked those it keeps in the machine's memory,
	// ready to return; Failed those that could not load; Loading those it is loading now.
	Resident int `json:"resident"`
	Parked   int `json:"parked"`
	Failed   int `json:"failed"`
	Loading  int `json:"loading"`
	Queued   int `json:"queued"`
	Running  int `json:"running"`
	// Paused is an administrator's pause on the service: Studio sends it nothing new.
	Paused bool `json:"paused,omitempty"`
}

// servicesStatus fills the Status button: what Radiance serves by kind, the account's work on each
// and, with the Cloud plugin, its daily usage.
func (a API) servicesStatus(ctx context.Context, account accounts.Account, _ plugin.None) ([]serviceDiagnostic, error) {
	load, err := a.DB.Jobs.QueueLoad(ctx, account.ID)
	if err != nil {
		return nil, err
	}
	models, err := a.Radiance.Catalogue(ctx, a.DB.Models, account)
	rows := []serviceDiagnostic{{ID: "images"}, {ID: "videos"}, {ID: "text"}, {ID: "cloud", State: "disabled"}}
	for _, model := range models {
		// A pool counts once, as lists offer it.
		if model.Member {
			continue
		}
		for i, serves := range []bool{model.Capabilities.Image, model.Capabilities.Video, model.Capabilities.Chat} {
			if !serves {
				continue
			}
			rows[i].Models++
			switch model.State {
			case "resident":
				rows[i].Resident++
			case "parked":
				rows[i].Parked++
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
	holds, err := a.DB.Jobs.ServiceHolds(ctx)
	if err != nil {
		return nil, err
	}
	for i := range rows {
		rows[i].Paused = slices.Contains(holds, serviceKinds[rows[i].ID])
	}
	if _, ok := a.Plugins["cloud"]; ok && account.Access.Features["cloudModels"] {
		rows[3].State = "configured"
	}
	return rows, nil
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

type health struct {
	Queue     jobs.QueueState    `json:"queue"`
	Plugins   []string           `json:"plugins"`
	Radiance  radianceDiagnostic `json:"radiance"`
	HeapBytes uint64             `json:"heapBytes,omitempty"`
}

func (a API) diagnostics(ctx context.Context, account accounts.Account, _ plugin.None) (health, error) {
	state, err := a.DB.Jobs.QueueState(ctx, account.ID)
	if err != nil {
		return health{}, err
	}
	admin := account.Role == accounts.Administrator
	var heap uint64
	if admin {
		var stats runtime.MemStats
		runtime.ReadMemStats(&stats)
		heap = stats.HeapAlloc
	}
	var engine radianceDiagnostic
	if fleet, err := a.Radiance.FleetLoad(ctx); err == nil {
		engine.Reachable, engine.Version = true, fleet.Version
		if admin {
			engine.Cards = fleet.Cards
			for _, m := range fleet.Models {
				if !m.Adapter {
					engine.Models = append(engine.Models, fleetDiagnostic{m.ID, m.State, m.InFlight, m.Waiting})
				}
			}
		}
	}
	return health{state, a.pluginNames, engine, heap}, nil
}

func (a API) usage(ctx context.Context, account accounts.Account, in plugin.UsageQuery) ([]statistics.UsageRecord, error) {
	days := 30
	if in.Days != "" {
		var err error
		days, err = strconv.Atoi(in.Days)
		if err != nil || days < 1 || days > 90 {
			return nil, plugin.ToolError{Message: "Choose a usage period from 1 to 90 days"}
		}
	}
	owner, err := usageOwner(account, in.Owner)
	if err != nil {
		return nil, err
	}
	rows, err := a.DB.Statistics.Usage(ctx, owner, days)
	nameOf := modelnames.Namer(ctx, a.DB.Models)
	for i := range rows {
		rows[i].ModelName = nameOf(rows[i].Model)
	}
	return rows, err
}

// stats answers what the account has made, its days counted in the browser's time zone.
func (a API) stats(ctx context.Context, account accounts.Account, in plugin.StatsQuery) (statistics.AccountStats, error) {
	zone, err := time.LoadLocation(cmp.Or(in.TimeZone, "UTC"))
	if err != nil {
		return statistics.AccountStats{}, plugin.ToolError{Message: "Choose a time zone"}
	}
	stats, err := a.DB.Statistics.Stats(ctx, account.ID, zone)
	if err == nil && stats.Model != "" {
		stats.ModelName = modelnames.Of(ctx, a.DB.Models, stats.Model)
	}
	return stats, err
}

type estimate struct {
	Seconds *float64 `json:"seconds,omitempty"`
	// Wait is how long the account's work ahead of the job is expected to run.
	Wait    float64 `json:"wait,omitempty"`
	Samples int     `json:"samples"`
}

func (a API) estimate(ctx context.Context, account accounts.Account, job jobs.Job) (estimate, error) {
	job, err := a.Queue.Prepare(ctx, account, job)
	if err != nil {
		return estimate{}, err
	}
	// The composer asks as someone writes in it.
	a.Queue.Attend()
	history, err := a.DB.Jobs.RecentTimings(ctx, account.ID, job.Kind, job.Provider, job.Model)
	if err != nil {
		return estimate{}, err
	}
	result := estimate{Samples: len(history)}
	if seconds, ok := jobs.ExpectedSeconds(job.Request, history); ok {
		result.Seconds = &seconds
	}
	// Cloud work runs beside the rest; local work waits behind what is running or queued.
	if job.Provider != provenance.ProviderCloud {
		ahead, err := a.DB.Jobs.Ahead(ctx, account.ID)
		if err != nil {
			return estimate{}, err
		}
		ahead = slices.DeleteFunc(ahead, func(waiting jobs.Job) bool { return waiting.Status == "queued" && job.Jumps(waiting) })
		wait, _, err := a.DB.Jobs.ExpectedTotal(ctx, account.ID, ahead)
		if err != nil {
			return estimate{}, err
		}
		result.Wait = math.Round(wait)
	}
	return result, nil
}

// usageOwner is whose usage to read: the caller's, or for an administrator any account's or, with no
// owner named, every account's (0).
func usageOwner(account accounts.Account, named string) (int64, error) {
	owner := account.ID
	if account.Role == accounts.Administrator {
		owner = 0
	}
	if named != "" {
		id, err := core.Positive(named)
		if err != nil {
			return 0, plugin.ToolError{Message: "Invalid usage owner"}
		}
		if id != account.ID && account.Role != accounts.Administrator {
			return 0, plugin.Refuse(http.StatusForbidden, "Administrator access required")
		}
		owner = id
	}
	return owner, nil
}
