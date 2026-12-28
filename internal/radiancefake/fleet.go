package radiancefake

import (
	"cmp"
	"net/http"
	"strconv"
	"sync"
	"time"
)

// Fleet is the load the fake's /admin/fleet reports for other clients, and whether its admission
// queue is full. It also counts the chat and embedding requests running at once.
type Fleet struct {
	mu                sync.Mutex
	inFlight, waiting int
	retryAfter        int
	full              bool
	// Delay holds each chat and embedding request, so overlapping requests would show.
	Delay         time.Duration
	running, peak int
	served        int
	embed         string
	free          int64
	twoCard       bool
	// refuse is why reloads and checks fail, empty while they pass; actions and reloads record the
	// admin calls the fake answered.
	refuse  string
	actions []string
	reloads int
	// chat is ChatModel's load, nil while it is always open.
	chat *loader
}

// Refuse has reloads and fleet checks refuse with reason, or pass again when it is empty.
func (f *Fleet) Refuse(reason string) {
	f.mu.Lock()
	f.refuse = reason
	f.mu.Unlock()
}

// Admin returns the model actions ("name/action") and the reloads the fake answered.
func (f *Fleet) Admin() ([]string, int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.actions...), f.reloads
}

func (f *Fleet) action(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	f.actions = append(f.actions, r.PathValue("name")+"/"+r.PathValue("action"))
	f.mu.Unlock()
	respond(w, http.StatusOK, map[string]any{"id": r.PathValue("name"), "state": "resident"})
}

// reload answers /admin/reload and, with check, /admin/reload/check as Radiance does.
func (f *Fleet) reload(check bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		reason := f.refuse
		if reason == "" && !check {
			f.reloads++
		}
		f.mu.Unlock()
		if reason != "" {
			respond(w, http.StatusBadRequest, map[string]any{"error": map[string]any{"message": "reload refused: " + reason}})
			return
		}
		respond(w, http.StatusOK, map[string]any{"reloaded": "/models/radiance.yaml"})
	}
}

// Room sets the embedding model's state, the memory card 0 has free and whether a two-card model is
// resident, for background work deciding whether it may load the embedding model.
func (f *Fleet) Room(embed string, free int64, twoCard bool) {
	f.mu.Lock()
	f.embed, f.free, f.twoCard = embed, free, twoCard
	f.mu.Unlock()
}

// Busy has /admin/fleet report requests running and waiting beside Studio's own.
func (f *Fleet) Busy(inFlight, waiting int) {
	f.mu.Lock()
	f.inFlight, f.waiting = inFlight, waiting
	f.mu.Unlock()
}

// Full refuses chat and embedding requests with 429 and Retry-After seconds, as Radiance does
// when its admission queue is full, until called again with full false.
func (f *Fleet) Full(full bool, retryAfter int) {
	f.mu.Lock()
	f.full, f.retryAfter = full, retryAfter
	f.mu.Unlock()
}

// Served returns how many chat and embedding requests the fake answered, and the most at once.
func (f *Fleet) Served() (int, int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.served, f.peak
}

// status reports rows as Radiance's fleet does: an adapter and a virtual name repeat the chat
// model's counts.
func (f *Fleet) status(w http.ResponseWriter, _ *http.Request) {
	f.mu.Lock()
	inFlight, waiting := f.inFlight+f.running, f.waiting
	embed, free, twoCard := cmp.Or(f.embed, "resident"), f.free, f.twoCard
	f.mu.Unlock()
	chat := map[string]any{"id": ChatModel, "state": "resident", "in_flight": inFlight, "waiting": waiting}
	if waiting > 0 {
		chat["state"], chat["waiting_for"] = "waiting", "accelerator"
	} else if f.chat != nil {
		chat["state"] = f.chat.current()
		if chat["state"] == "loading" {
			chat["doing"], chat["load_progress"] = "loading", map[string]any{"phase": "reading", "read_bytes": 4, "total_bytes": 10}
		}
	}
	models := []map[string]any{
		chat,
		{"id": ChatModel + ":" + Adapter, "parent": ChatModel, "adapter": true, "state": chat["state"], "in_flight": inFlight, "waiting": waiting},
		{"id": "fixture-assistant", "state": chat["state"], "in_flight": inFlight, "waiting": waiting},
		{"id": EmbedModel, "state": embed, "in_flight": 0, "waiting": 0},
		{"id": "fixture-video", "file": "fixture-video-weights-v4.rad", "state": "cold", "in_flight": 0, "waiting": 0},
		{"id": "fixture-heavy", "state": "failed", "error": "weights missing", "error_code": "weights_unavailable", "in_flight": 0, "waiting": 0},
		{"id": "fixture-parked", "state": "parked", "in_flight": 0, "waiting": 0},
	}
	if twoCard {
		models = append(models, map[string]any{"id": "fixture-two-card", "state": "resident", "tp": 2, "in_flight": 0, "waiting": 0})
	}
	respond(w, http.StatusOK, map[string]any{"version": "fake", "models": models, "cards": []map[string]any{{"card": 0, "free_bytes": free}, {"card": 1, "free_bytes": 0}}})
}

func dashboard(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>radiance</title></head><body><main>Radiance Dashboard</main></body></html>`))
}

func (f *Fleet) history(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	inFlight, waiting := f.inFlight+f.running, f.waiting
	embed, free := cmp.Or(f.embed, "resident"), f.free
	f.mu.Unlock()
	const totalVRAM = int64(24) << 30
	if free <= 0 {
		free = int64(10) << 30
	}
	used := max(int64(0), totalVRAM-free)
	now := float64(time.Now().Unix())
	since, _ := strconv.ParseFloat(r.URL.Query().Get("since"), 64)
	var ts []float64
	var busy, power, temp, memb, freeCol, procCol []float64
	for i := 29; i >= 0; i-- {
		t := now - float64(i*10)
		if since > 0 && t <= since {
			continue
		}
		ts = append(ts, t)
		wave := float64(i%6) / 10.0
		busy = append(busy, 0.25+wave*0.5)
		power = append(power, 95+wave*120)
		temp = append(temp, 52+wave*16)
		memb = append(memb, 0.2+wave*0.35)
		freeCol = append(freeCol, float64(free))
		procCol = append(procCol, float64(used))
	}
	respond(w, http.StatusOK, map[string]any{
		"keep_s": 3600,
		"t":      ts,
		"c": map[string]any{
			"busy0":    busy,
			"power0":   power,
			"temp0":    temp,
			"memb0":    memb,
			"free0":    freeCol,
			"process0": procCol,
		},
		"live": map[string]any{
			"version":  "fake",
			"uptime_s": 7200,
			"host": map[string]any{
				"budget_bytes": int64(64) << 30,
				"held_bytes":   int64(8) << 30,
				"copies_bytes": int64(4) << 30,
			},
			"cards": []map[string]any{
				{
					"card":          0,
					"name":          "Fixture Accelerator",
					"vram_bytes":    totalVRAM,
					"free_bytes":    free,
					"used_bytes":    used,
					"process_bytes": used,
					"busy":          0.42,
					"mem_busy":      0.31,
					"power_w":       145.0,
					"temp_c":        61.0,
					"fan_pct":       38.0,
					"sclk_mhz":      2150.0,
				},
			},
			"models": []map[string]any{
				{"id": ChatModel, "state": "resident", "cards": []int{0}, "vram_bytes_per_card": int64(8) << 30, "in_flight": inFlight, "waiting": waiting, "loads": 1, "load_seconds": 3.2},
				{"id": ChatModel + ":" + Adapter, "parent": ChatModel, "adapter": true, "state": "resident", "in_flight": inFlight, "waiting": waiting},
				{"id": EmbedModel, "state": embed, "cards": []int{0}, "vram_bytes_per_card": int64(2) << 30, "loads": 1, "load_seconds": 0.9},
				{"id": "fixture-parked", "state": "parked", "host_bytes": int64(4) << 30, "loads": 2, "parks": 1},
			},
		},
	})
}

func (f *Fleet) admit(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		if f.full {
			retryAfter := f.retryAfter
			f.mu.Unlock()
			w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
			problem(w, http.StatusTooManyRequests, "the admission queue is full; retry after "+strconv.Itoa(retryAfter)+"s")
			return
		}
		f.running++
		f.served++
		f.peak = max(f.peak, f.running)
		delay := f.Delay
		f.mu.Unlock()
		defer func() {
			f.mu.Lock()
			f.running--
			f.mu.Unlock()
		}()
		time.Sleep(delay)
		next(w, r)
	}
}
