package monitoring

import (
	"context"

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
