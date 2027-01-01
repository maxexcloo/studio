package monitoring

import (
	"context"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// Performance is Administration › Performance's speeds: Studio's own samples and, where
// the Cloud plugin reads it, the chat gateway's traffic.
type Performance struct {
	Models []statistics.ModelPerformance `json:"models"`
	// Gateway is nil unless plugins.cloud.chat.metrics-url is set.
	Gateway *GatewayPerformance `json:"gateway,omitempty"`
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
	if cloud := a.Plugins["cloud"].Cloud; cloud != nil && cloud.Traffic != nil {
		traffic, err := cloud.Traffic(ctx)
		out.Gateway = &GatewayPerformance{Available: err == nil, Models: append([]plugin.Traffic{}, traffic...)}
		for i := range out.Gateway.Models {
			out.Gateway.Models[i].ModelName = nameOf(out.Gateway.Models[i].Model)
		}
	}
	return out, nil
}

// Cards is Radiance's accelerators and how many requests wait for room on them, which belong to no
// one card until their model loads.
type Cards struct {
	Cards   []Card `json:"cards"`
	Waiting int    `json:"waiting,omitempty"`
}

// Card is one of Radiance's accelerators, and the models holding memory on it or that
// Radiance is moving on or off the cards.
type Card struct {
	Card   int         `json:"card"`
	Models []CardModel `json:"models,omitempty"`
}

// CardModel is what a model holds on one card, its state, such as resident or parked, and what
// Radiance is doing with it, such as restoring.
type CardModel struct {
	Model string `json:"model"`
	State string `json:"state"`
	Bytes int64  `json:"bytes,omitempty"`
	Doing string `json:"doing,omitempty"`
}

// cards answers what each accelerator holds and how many requests wait for room for Administration › Workers,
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
			card := Card{Card: c.Card}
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
