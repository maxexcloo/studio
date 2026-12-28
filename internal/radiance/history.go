package radiance

import (
	"context"
	"math"
	"net/http"
	"strconv"
)

// History is Radiance's GET /history response: ring-buffered time-series columns and the latest
// live fleet snapshot.
type History struct {
	KeepSeconds int                   `json:"keep_s"`
	Timestamps  []float64             `json:"t"`
	Columns     map[string][]*float64 `json:"c"`
	Live        *HistoryFleet         `json:"live,omitempty"`
}

// HistoryFleet is the live /admin/fleet snapshot embedded in Radiance's /history response.
type HistoryFleet struct {
	Version string         `json:"version,omitempty"`
	UptimeS float64        `json:"uptime_s,omitempty"`
	Cards   []HistoryCard  `json:"cards,omitempty"`
	Models  []HistoryModel `json:"models,omitempty"`
	Host    *HistoryHost   `json:"host,omitempty"`
}

// HistoryCard is one accelerator's live telemetry in Radiance's fleet snapshot.
type HistoryCard struct {
	Card         int      `json:"card"`
	Name         string   `json:"name,omitempty"`
	VRAMBytes    int64    `json:"vram_bytes,omitempty"`
	FreeBytes    int64    `json:"free_bytes,omitempty"`
	UsedBytes    int64    `json:"used_bytes,omitempty"`
	ProcessBytes int64    `json:"process_bytes,omitempty"`
	Busy         *float64 `json:"busy,omitempty"`
	MemBusy      *float64 `json:"mem_busy,omitempty"`
	PowerW       *float64 `json:"power_w,omitempty"`
	TempC        *float64 `json:"temp_c,omitempty"`
	TempMemC     *float64 `json:"temp_mem_c,omitempty"`
	FanPct       *float64 `json:"fan_pct,omitempty"`
	SClkMHz      *float64 `json:"sclk_mhz,omitempty"`
	MClkMHz      *float64 `json:"mclk_mhz,omitempty"`
}

// HistoryModel is one model's live state and memory footprint in Radiance's fleet snapshot.
type HistoryModel struct {
	ID               string           `json:"id"`
	Adapter          bool             `json:"adapter,omitempty"`
	Parent           string           `json:"parent,omitempty"`
	State            string           `json:"state"`
	Doing            string           `json:"doing,omitempty"`
	Cards            []int            `json:"cards,omitempty"`
	VRAMBytesPerCard int64            `json:"vram_bytes_per_card,omitempty"`
	VRAMBytesByCard  map[string]int64 `json:"vram_bytes_by_card,omitempty"`
	HostBytes        int64            `json:"host_bytes,omitempty"`
	HostPinnedBytes  int64            `json:"host_pinned_bytes,omitempty"`
	InFlight         int              `json:"in_flight,omitempty"`
	Waiting          int              `json:"waiting,omitempty"`
	Loads            int              `json:"loads,omitempty"`
	Parks            int              `json:"parks,omitempty"`
	Restores         int              `json:"restores,omitempty"`
	LoadSeconds      float64          `json:"load_seconds,omitempty"`
	Pinned           bool             `json:"pinned,omitempty"`
	Error            string           `json:"error,omitempty"`
}

// HistoryHost is Radiance's host memory budget and pinned usage.
type HistoryHost struct {
	BudgetBytes int64  `json:"budget_bytes,omitempty"`
	CopiesBytes int64  `json:"copies_bytes,omitempty"`
	HeldBytes   int64  `json:"held_bytes,omitempty"`
	DiskTier    string `json:"disk_tier,omitempty"`
}

// History reads Radiance's fleet time-series ring buffer from GET /history, optionally returning
// only samples newer than since (Unix epoch seconds).
func (c *Client) History(ctx context.Context, since float64) (History, error) {
	path := "/history"
	if since > 0 && !math.IsInf(since, 0) {
		path += "?since=" + strconv.FormatFloat(since, 'f', 3, 64)
	}
	var history History
	err := c.json(ctx, http.MethodGet, path, nil, &history)
	return history, err
}
