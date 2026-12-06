package radiancefake

import (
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
// model's counts, and another client's request waits for room a video model never finds.
func (f *Fleet) status(w http.ResponseWriter, _ *http.Request) {
	f.mu.Lock()
	inFlight, waiting := f.inFlight+f.running, f.waiting
	f.mu.Unlock()
	chat := map[string]any{"id": ChatModel, "state": "resident", "in_flight": inFlight, "waiting": waiting}
	if waiting > 0 {
		chat["state"], chat["waiting_for"] = "waiting", "accelerator"
	}
	respond(w, http.StatusOK, map[string]any{"models": []map[string]any{
		chat,
		{"id": ChatModel + ":" + Adapter, "parent": ChatModel, "adapter": true, "state": chat["state"], "in_flight": inFlight, "waiting": waiting},
		{"id": "fixture-assistant", "state": chat["state"], "in_flight": inFlight, "waiting": waiting},
		{"id": EmbedModel, "state": "resident", "in_flight": 0, "waiting": 0},
		{"id": "fixture-video", "file": "fixture-video-weights-v4.rad", "state": "waiting", "waiting_for": "accelerator", "in_flight": 0, "waiting": 1},
		{"id": "fixture-heavy", "state": "failed", "in_flight": 0, "waiting": 0},
		{"id": "fixture-parked", "state": "parked", "in_flight": 0, "waiting": 0},
	}})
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
