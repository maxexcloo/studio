package monitoring_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/httpapi/monitoring"
)

func TestRadianceHistoryDownsamplesAndFiltersColumns(t *testing.T) {
	t.Parallel()
	const samples = 400
	timestamps := make([]float64, samples)
	busy := make([]float64, samples)
	modelState := make([]float64, samples)
	for i := range samples {
		timestamps[i] = float64(1_700_000_000 + i)
		busy[i] = 0.5
		modelState[i] = 3
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/history" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"keep_s": 3600,
			"t":      timestamps,
			"c": map[string]any{
				"busy0":        busy,
				"s:chat-model": modelState,
				"c0:chat":      busy,
			},
			"live": map[string]any{
				"version":  "v1.2.3",
				"uptime_s": 3600,
				"cards":    []map[string]any{{"card": 0, "name": "GPU 0", "vram_bytes": 24 << 30, "free_bytes": 12 << 30, "busy": 0.5, "power_w": 180.0, "temp_c": 64.0}},
				"models": []map[string]any{
					{"id": "chat-model", "state": "resident", "cards": []int{0}, "vram_bytes_per_card": 8 << 30, "in_flight": 1},
					{"id": "chat-model:lora", "adapter": true, "state": "resident", "in_flight": 1},
				},
			},
		})
	}))
	defer upstream.Close()

	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	got := apitest.ReadJSON[monitoring.RadianceHistory](t, apitest.Request(t, f, "GET", "/api/admin/radiance/history?window=900", "", nil, 200))
	if !got.Available || !got.HistoryAvailable {
		t.Fatalf("expected available history, got %+v", got)
	}
	if len(got.Timestamps) > 240 || len(got.Timestamps) == 0 {
		t.Fatalf("timestamps length = %d, want (0, 240]", len(got.Timestamps))
	}
	if _, ok := got.Columns["busy0"]; !ok {
		t.Fatalf("missing busy0 column: %v", got.Columns)
	}
	if _, ok := got.Columns["s:chat-model"]; ok {
		t.Fatalf("unexpected non-card column s:chat-model")
	}
	if got.Live == nil || len(got.Live.Cards) != 1 || len(got.Live.Models) != 1 {
		t.Fatalf("expected 1 card and 1 non-adapter model, got %+v", got.Live)
	}
	if got.Live.Models[0].ID != "chat-model" || got.Live.Models[0].VRAMBytes != 8<<30 {
		t.Fatalf("unexpected model row: %+v", got.Live.Models[0])
	}
}

func TestRadianceHistoryFallsBackToFleetWhenUnsupported(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/admin/fleet" {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"version": "older",
				"cards":   []map[string]any{{"card": 0, "free_bytes": 10 << 30}},
				"models":  []map[string]any{{"id": "m1", "state": "resident"}},
			})
			return
		}
		http.NotFound(w, r)
	}))
	defer upstream.Close()

	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	got := apitest.ReadJSON[monitoring.RadianceHistory](t, apitest.Request(t, f, "GET", "/api/admin/radiance/history", "", nil, 200))
	if !got.Available || got.HistoryAvailable {
		t.Fatalf("expected live-only fallback, got %+v", got)
	}
	if got.Live == nil || got.Live.Version != "older" || len(got.Live.Cards) != 1 || len(got.Live.Models) != 1 {
		t.Fatalf("unexpected fallback live snapshot: %+v", got.Live)
	}
}
