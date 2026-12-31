package httpapi

import (
	"cmp"
	"context"
	"net/http"
	"runtime"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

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
