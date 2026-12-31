package monitoring

import (
	"context"
	"strconv"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// Performance is Administration › Performance's speeds: Studio's own samples, Radiance's fleet
// now and, where the Cloud plugin reads it, the chat gateway's traffic.
type Performance struct {
	Models []statistics.ModelPerformance `json:"models"`
	Fleet  []FleetPerformance            `json:"fleet"`
	// Gateway is nil unless plugins.cloud.chat.metrics-url is set.
	Gateway *GatewayPerformance `json:"gateway,omitempty"`
}

// FleetPerformance is how long a Radiance model's last load, park and return from parking took,
// and a resident chat model's live speeds.
type FleetPerformance struct {
	Model          string  `json:"model"`
	ModelName      string  `json:"modelName"`
	State          string  `json:"state"`
	LoadSeconds    float64 `json:"loadSeconds,omitempty"`
	ParkSeconds    float64 `json:"parkSeconds,omitempty"`
	RestoreSeconds float64 `json:"restoreSeconds,omitempty"`
	PrefillTPS     float64 `json:"prefillTps,omitempty"`
	DecodeTPS      float64 `json:"decodeTps,omitempty"`
}

// GatewayPerformance is the chat gateway's traffic since it started, from every client.
type GatewayPerformance struct {
	// Available is false while the gateway's metrics can't be read.
	Available bool             `json:"available"`
	Models    []plugin.Traffic `json:"models"`
}

func (a API) Performance(ctx context.Context, account accounts.Account, in plugin.PeriodQuery) (Performance, error) {
	if err := core.Administrators(account); err != nil {
		return Performance{}, err
	}
	days := 30
	if in.Days == "7" {
		days = 7
	}
	models, err := a.DB.Statistics.Performance(ctx, days)
	if err != nil {
		return Performance{}, err
	}
	nameOf := modelnames.Namer(ctx, a.DB.Models)
	for i := range models {
		models[i].ModelName = nameOf(models[i].Model)
	}
	out := Performance{Models: models}
	var wg sync.WaitGroup
	wg.Go(func() { out.Fleet = a.fleetPerformance(ctx) })
	if cloud := a.Plugins["cloud"].Cloud; cloud != nil && cloud.Traffic != nil {
		wg.Go(func() {
			traffic, err := cloud.Traffic(ctx)
			out.Gateway = &GatewayPerformance{Available: err == nil, Models: append([]plugin.Traffic{}, traffic...)}
		})
	}
	wg.Wait()
	for i := range out.Fleet {
		out.Fleet[i].ModelName = nameOf(out.Fleet[i].Model)
	}
	if out.Gateway != nil {
		for i := range out.Gateway.Models {
			out.Gateway.Models[i].ModelName = nameOf(out.Gateway.Models[i].Model)
		}
	}
	return out, nil
}

// fleetPerformance is empty while Radiance doesn't answer.
func (a API) fleetPerformance(ctx context.Context) []FleetPerformance {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	rows := []FleetPerformance{}
	fleet, err := a.Radiance.FleetLoad(ctx)
	if err != nil {
		return rows
	}
	for _, m := range fleet.Models {
		if !m.Adapter && (m.State == "resident" || m.LoadSeconds+m.ParkSeconds+m.RestoreSeconds > 0) {
			rows = append(rows, FleetPerformance{Model: m.ID, State: m.State, LoadSeconds: m.LoadSeconds,
				ParkSeconds: m.ParkSeconds, RestoreSeconds: m.RestoreSeconds})
		}
	}
	var wg sync.WaitGroup
	for i := range rows {
		if row := &rows[i]; row.State == "resident" {
			wg.Go(func() {
				// Only a text model has live speeds; the rest answer without them.
				if stats, err := a.Radiance.Stats(ctx, row.Model); err == nil {
					row.PrefillTPS, row.DecodeTPS = stats.PrefillTPS, stats.DecodeTPS
				}
			})
		}
	}
	wg.Wait()
	return rows
}

// Cards is Radiance's accelerators and how many requests wait for room on them, which belong to no
// one card until their model loads.
type Cards struct {
	Cards   []Card `json:"cards"`
	Waiting int    `json:"waiting,omitempty"`
}

// Card is one of Radiance's accelerators, its memory and the models holding memory on it or that
// Radiance is moving on or off the cards.
type Card struct {
	Card       int         `json:"card"`
	FreeBytes  int64       `json:"freeBytes"`
	TotalBytes int64       `json:"totalBytes,omitempty"`
	Models     []CardModel `json:"models,omitempty"`
}

// CardModel is what a model holds on one card, its state, such as resident or parked, and what
// Radiance is doing with it, such as restoring.
type CardModel struct {
	Model string `json:"model"`
	State string `json:"state"`
	Bytes int64  `json:"bytes,omitempty"`
	Doing string `json:"doing,omitempty"`
}

// cards answers each accelerator's memory and fleet wait pressure for Administration › Workers,
// empty while Radiance doesn't answer.
func (a API) cards(ctx context.Context, account accounts.Account, _ plugin.None) (Cards, error) {
	out := Cards{Cards: []Card{}}
	if err := core.Administrators(account); err != nil {
		return out, err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if fleet, err := a.Radiance.FleetLoad(ctx); err == nil {
		for _, m := range fleet.Models {
			if m.Adapter {
				continue
			}
			if m.Waiting > 0 {
				out.Waiting += m.Waiting
			} else if m.State == "waiting" || m.WaitingFor != "" {
				out.Waiting++
			}
		}
		for _, c := range fleet.Cards {
			card := Card{Card: c.Card, FreeBytes: c.FreeBytes, TotalBytes: c.TotalBytes}
			for _, m := range fleet.Models {
				if held := m.VRAMByCard[strconv.Itoa(c.Card)]; held > 0 || m.Doing != "" {
					card.Models = append(card.Models, CardModel{m.ID, m.State, held, m.Doing})
				}
			}
			out.Cards = append(out.Cards, card)
		}
	}
	return out, nil
}
