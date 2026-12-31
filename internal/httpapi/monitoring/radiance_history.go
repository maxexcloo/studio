package monitoring

import (
	"context"
	"errors"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

const (
	defaultHistoryWindow = 300
	minHistoryWindow     = 60
	maxHistoryWindow     = 3600
	maxHistoryPoints     = 240
)

// RadianceHistory is Administration › Monitoring › Radiance's telemetry snapshot and recent
// time-series from Radiance's HTTP /history endpoint.
type RadianceHistory struct {
	Available        bool                  `json:"available"`
	HistoryAvailable bool                  `json:"historyAvailable"`
	Error            string                `json:"error,omitempty"`
	KeepSeconds      int                   `json:"keepSeconds,omitempty"`
	Timestamps       []float64             `json:"timestamps"`
	Columns          map[string][]*float64 `json:"columns"`
	Live             *RadianceHistoryFleet `json:"live,omitempty"`
}

// RadianceHistoryFleet is the latest fleet snapshot accompanying the history series.
type RadianceHistoryFleet struct {
	Version string                 `json:"version,omitempty"`
	UptimeS float64                `json:"uptimeSeconds,omitempty"`
	Cards   []RadianceHistoryCard  `json:"cards"`
	Models  []RadianceHistoryModel `json:"models"`
	Host    *RadianceHistoryHost   `json:"host,omitempty"`
}

// RadianceHistoryCard is one accelerator's live telemetry.
type RadianceHistoryCard struct {
	Card         int      `json:"card"`
	Name         string   `json:"name,omitempty"`
	VRAMBytes    int64    `json:"vramBytes,omitempty"`
	FreeBytes    int64    `json:"freeBytes,omitempty"`
	UsedBytes    int64    `json:"usedBytes,omitempty"`
	ProcessBytes int64    `json:"processBytes,omitempty"`
	Busy         *float64 `json:"busy,omitempty"`
	MemBusy      *float64 `json:"memBusy,omitempty"`
	PowerW       *float64 `json:"powerW,omitempty"`
	TempC        *float64 `json:"tempC,omitempty"`
	TempMemC     *float64 `json:"tempMemC,omitempty"`
	FanPct       *float64 `json:"fanPct,omitempty"`
	SClkMHz      *float64 `json:"sclkMhz,omitempty"`
	MClkMHz      *float64 `json:"mclkMhz,omitempty"`
}

// RadianceHistoryModel is one fleet model's live state and memory footprint.
type RadianceHistoryModel struct {
	ID        string `json:"id"`
	ModelName string `json:"modelName"`
	State     string `json:"state"`
	// Doing is what Radiance is doing with the model now, such as restoring.
	Doing       string  `json:"doing,omitempty"`
	Cards       []int   `json:"cards,omitempty"`
	VRAMBytes   int64   `json:"vramBytes,omitempty"`
	HostBytes   int64   `json:"hostBytes,omitempty"`
	InFlight    int     `json:"inFlight,omitempty"`
	Waiting     int     `json:"waiting,omitempty"`
	Loads       int     `json:"loads,omitempty"`
	Parks       int     `json:"parks,omitempty"`
	Restores    int     `json:"restores,omitempty"`
	LoadSeconds float64 `json:"loadSeconds,omitempty"`
	Pinned      bool    `json:"pinned,omitempty"`
	Error       string  `json:"error,omitempty"`
}

// RadianceHistoryHost is Radiance's host memory budget and usage.
type RadianceHistoryHost struct {
	BudgetBytes int64  `json:"budgetBytes,omitempty"`
	CopiesBytes int64  `json:"copiesBytes,omitempty"`
	HeldBytes   int64  `json:"heldBytes,omitempty"`
	DiskTier    string `json:"diskTier,omitempty"`
}

var cardColumnPrefixes = []string{
	"busy", "memb", "power", "temp", "tmem", "fan", "sclk", "mclk", "free", "process",
}

type historyWindow struct {
	Seconds string `json:"-" query:"window"`
}

// radianceHistory returns fleet telemetry and recent time-series from Radiance's /history endpoint.
func (a API) radianceHistory(ctx context.Context, account accounts.Account, in historyWindow) (RadianceHistory, error) {
	if err := core.Administrators(account); err != nil {
		return RadianceHistory{}, err
	}
	window := defaultHistoryWindow
	if parsed, err := strconv.Atoi(in.Seconds); err == nil {
		window = min(max(parsed, minHistoryWindow), maxHistoryWindow)
	}
	out := RadianceHistory{Timestamps: []float64{}, Columns: map[string][]*float64{}}
	if a.Radiance == nil {
		out.Error = "Radiance is not configured."
		return out, nil
	}
	nameOf := modelnames.Namer(ctx, a.DB.Models)
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	raw, err := a.Radiance.History(ctx, float64(time.Now().Unix()-int64(window)))
	if err != nil {
		if response, ok := errors.AsType[*radiance.HTTPError](err); ok && (response.Status == http.StatusNotFound || response.Status == http.StatusMethodNotAllowed || response.Status == http.StatusNotImplemented) {
			if fleet, fleetErr := a.Radiance.FleetLoad(ctx); fleetErr == nil {
				out.Available, out.Live = true, fleetSnapshotFallback(fleet, nameOf)
				return out, nil
			}
		}
		out.Error = err.Error()
		return out, nil
	}
	out.Available, out.HistoryAvailable, out.KeepSeconds = true, true, raw.KeepSeconds
	out.Timestamps, out.Columns = downsampleHistory(raw.Timestamps, filterCardColumns(raw.Columns), maxHistoryPoints)
	if raw.Live != nil {
		out.Live = mapHistoryFleet(raw.Live, nameOf)
	}
	return out, nil
}

func filterCardColumns(cols map[string][]*float64) map[string][]*float64 {
	out := make(map[string][]*float64)
	for key, values := range cols {
		if isCardColumn(key) {
			out[key] = values
		}
	}
	return out
}

func isCardColumn(key string) bool {
	for _, prefix := range cardColumnPrefixes {
		if rest, ok := strings.CutPrefix(key, prefix); ok && rest != "" {
			if _, err := strconv.Atoi(rest); err == nil {
				return true
			}
		}
	}
	return false
}

func downsampleHistory(timestamps []float64, cols map[string][]*float64, limit int) ([]float64, map[string][]*float64) {
	n := len(timestamps)
	if n == 0 {
		return []float64{}, cols
	}
	if n <= limit || limit <= 0 {
		return timestamps, cols
	}
	outT := make([]float64, limit)
	outC := make(map[string][]*float64, len(cols))
	for k := range cols {
		outC[k] = make([]*float64, limit)
	}
	for b := range limit {
		start := b * n / limit
		end := (b + 1) * n / limit
		if end <= start {
			end = start + 1
		}
		outT[b] = timestamps[end-1]
		for k, series := range cols {
			var sum float64
			var count int
			for i := start; i < end && i < len(series); i++ {
				if series[i] != nil && !math.IsNaN(*series[i]) && !math.IsInf(*series[i], 0) {
					sum += *series[i]
					count++
				}
			}
			if count > 0 {
				avg := math.Round((sum/float64(count))*10000) / 10000
				outC[k][b] = &avg
			}
		}
	}
	return outT, outC
}

func mapHistoryFleet(f *radiance.HistoryFleet, nameOf func(string) string) *RadianceHistoryFleet {
	cards := make([]RadianceHistoryCard, len(f.Cards))
	for i, c := range f.Cards {
		cards[i] = RadianceHistoryCard{
			Card:         c.Card,
			Name:         c.Name,
			VRAMBytes:    c.VRAMBytes,
			FreeBytes:    c.FreeBytes,
			UsedBytes:    c.UsedBytes,
			ProcessBytes: c.ProcessBytes,
			Busy:         c.Busy,
			MemBusy:      c.MemBusy,
			PowerW:       c.PowerW,
			TempC:        c.TempC,
			TempMemC:     c.TempMemC,
			FanPct:       c.FanPct,
			SClkMHz:      c.SClkMHz,
			MClkMHz:      c.MClkMHz,
		}
	}
	models := make([]RadianceHistoryModel, 0, len(f.Models))
	for _, m := range f.Models {
		if m.Adapter {
			continue
		}
		var vram int64
		if len(m.VRAMBytesByCard) > 0 {
			for _, b := range m.VRAMBytesByCard {
				vram += b
			}
		} else if m.State == "resident" {
			vram = m.VRAMBytesPerCard * int64(max(len(m.Cards), 1))
		}
		models = append(models, RadianceHistoryModel{
			ID:          m.ID,
			ModelName:   nameOf(m.ID),
			State:       m.State,
			Doing:       m.Doing,
			Cards:       m.Cards,
			VRAMBytes:   vram,
			HostBytes:   m.HostBytes + m.HostPinnedBytes,
			InFlight:    m.InFlight,
			Waiting:     m.Waiting,
			Loads:       m.Loads,
			Parks:       m.Parks,
			Restores:    m.Restores,
			LoadSeconds: m.LoadSeconds,
			Pinned:      m.Pinned,
			Error:       m.Error,
		})
	}
	var host *RadianceHistoryHost
	if f.Host != nil {
		host = &RadianceHistoryHost{
			BudgetBytes: f.Host.BudgetBytes,
			CopiesBytes: f.Host.CopiesBytes,
			HeldBytes:   f.Host.HeldBytes,
			DiskTier:    f.Host.DiskTier,
		}
	}
	return &RadianceHistoryFleet{
		Version: f.Version,
		UptimeS: f.UptimeS,
		Cards:   cards,
		Models:  models,
		Host:    host,
	}
}

func fleetSnapshotFallback(fleet radiance.Fleet, nameOf func(string) string) *RadianceHistoryFleet {
	cards := make([]RadianceHistoryCard, len(fleet.Cards))
	for i, c := range fleet.Cards {
		cards[i] = RadianceHistoryCard{
			Card:      c.Card,
			FreeBytes: c.FreeBytes,
		}
	}
	models := make([]RadianceHistoryModel, 0, len(fleet.Models))
	for _, m := range fleet.Models {
		if m.Adapter {
			continue
		}
		// A Radiance that doesn't say what each card holds gives only a loaded model's charge.
		vram := m.VRAM()
		if m.VRAMByCard == nil && m.State == "resident" {
			vram = m.Charge * int64(max(m.TP, 1))
		}
		models = append(models, RadianceHistoryModel{
			ID:          m.ID,
			ModelName:   nameOf(m.ID),
			State:       m.State,
			Doing:       m.Doing,
			VRAMBytes:   vram,
			InFlight:    m.InFlight,
			Waiting:     m.Waiting,
			LoadSeconds: m.LoadSeconds,
			Pinned:      m.Pinned,
		})
	}
	return &RadianceHistoryFleet{
		Version: fleet.Version,
		Cards:   cards,
		Models:  models,
	}
}
