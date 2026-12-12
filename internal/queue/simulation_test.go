package queue_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// simSecond is one simulated second in real time.
const simSecond = 20 * time.Millisecond

// simEngine is one model Radiance can load: tp cards, seconds per image alone on them, and lanes.
// The time of a pass grows linearly with its images, as measured on Venus.
type simEngine struct {
	name    string
	tp      int
	seconds float64
	lanes   int

	state   string // cold, loading or resident
	cards   []int
	readyAt float64
	queue   []*simRequest
}

type simPool struct {
	name    string
	members []string
	backlog string
	balance bool
}

type simRequest struct {
	priority int
	n        int
	arrived  float64
	admitted bool
	left     []float64 // each image's remaining seconds alone
	images   chan int
	account  string
}

// simRadiance serves /v1/models and streamed image generations, placing members on cards and
// routing pools as docs/MULTIMODEL.md describes.
type simRadiance struct {
	mu      sync.Mutex
	start   time.Time
	cards   int
	load    float64
	engines map[string]*simEngine
	order   []string
	pools   map[string]*simPool
	last    float64
	idle    float64      // card-seconds with no work since the first request
	idles   [][2]float64 // idle at each step, by time
	first   float64
	busy    bool
	results map[string][]float64 // completion times by account
}

func (s *simRadiance) now() float64 { return float64(time.Since(s.start)) / float64(simSecond) }

func (s *simRadiance) engine(name string) *simEngine { return s.engines[name] }

func (s *simRadiance) busyEngine(e *simEngine) bool { return len(e.queue) > 0 }

// freeCards lists the cards no busy model holds, unoccupied ones first.
func (s *simRadiance) freeCards() []int {
	held := map[int]bool{}
	occupied := map[int]bool{}
	for _, e := range s.engines {
		for _, c := range e.cards {
			occupied[c] = true
			if s.busyEngine(e) || e.state == "loading" {
				held[c] = true
			}
		}
	}
	var free []int
	for c := range s.cards {
		if !held[c] && !occupied[c] {
			free = append(free, c)
		}
	}
	for c := range s.cards {
		if !held[c] && occupied[c] {
			free = append(free, c)
		}
	}
	return free
}

func (s *simRadiance) route(id string, priority int) *simEngine {
	pool, ok := s.pools[id]
	if !ok {
		return s.engines[id]
	}
	members := make([]*simEngine, len(pool.members))
	for i, m := range pool.members {
		members[i] = s.engines[m]
	}
	var open *simEngine
	for _, e := range members {
		if e.state == "resident" && (open == nil || pool.balance && len(e.queue) < len(open.queue)) {
			open = e
		}
	}
	if open != nil {
		return open
	}
	for _, e := range members {
		if e.state == "loading" {
			return e
		}
	}
	if priority >= 0 {
		for _, e := range members {
			if len(s.freeCards()) >= e.tp {
				return e
			}
		}
	}
	return members[0]
}

// step advances the simulation to now: loads finish, cold models with work load where their cards
// are free (idle models leave), requests are admitted to free lanes, and admitted images progress.
func (s *simRadiance) step() {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	dt := now - s.last
	s.last = now
	busyCards := 0
	for _, name := range s.order {
		e := s.engines[name]
		if e.state == "loading" && now >= e.readyAt {
			e.state = "resident"
		}
		if e.state == "cold" && len(e.queue) > 0 {
			if free := s.freeCards(); len(free) >= e.tp {
				e.cards = free[:e.tp]
				for _, other := range s.engines {
					if other != e && other.state != "cold" && slices.ContainsFunc(other.cards, func(c int) bool { return slices.Contains(e.cards, c) }) {
						other.state, other.cards = "cold", nil
					}
				}
				e.state, e.readyAt = "loading", now+s.load
			}
		}
		if e.state == "loading" {
			busyCards += e.tp
		}
		if e.state != "resident" {
			continue
		}
		used := 0
		for _, r := range e.queue {
			if r.admitted {
				used += r.n
			}
		}
		for _, r := range e.queue {
			if !r.admitted {
				if e.lanes-used < r.n {
					break
				}
				r.admitted, used = true, used+r.n
			}
		}
		if used > 0 {
			busyCards += e.tp
		}
		share := dt / float64(max(used, 1))
		kept := e.queue[:0]
		for _, r := range e.queue {
			if r.admitted {
				done := true
				for i := range r.left {
					if r.left[i] > 0 {
						if r.left[i] -= share; r.left[i] <= 0 {
							r.images <- i
							s.results[r.account] = append(s.results[r.account], now)
						} else {
							done = false
						}
					}
				}
				if done {
					close(r.images)
					continue
				}
			}
			kept = append(kept, r)
		}
		e.queue = kept
	}
	if s.busy {
		s.idle += dt * float64(s.cards-min(busyCards, s.cards))
		s.idles = append(s.idles, [2]float64{now, s.idle})
	}
}

func (s *simRadiance) run(ctx context.Context) {
	ticker := time.NewTicker(time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.step()
		}
	}
}

func (s *simRadiance) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/v1/models":
		s.mu.Lock()
		cards := []map[string]any{}
		for _, name := range s.order {
			cards = append(cards, map[string]any{"id": name, "object": "model", "state": s.engines[name].state,
				"capabilities": map[string]any{"image_generation": true, "image_max_batch": s.engines[name].lanes}})
		}
		for name, pool := range s.pools {
			card := map[string]any{"id": name, "object": "model", "virtual": true, "pool": pool.members,
				"capabilities": map[string]any{"image_generation": true}}
			if pool.backlog != "" {
				card["metadata"] = map[string]any{"backlog": pool.backlog}
			}
			cards = append(cards, card)
		}
		s.mu.Unlock()
		_ = json.NewEncoder(w).Encode(map[string]any{"object": "list", "data": cards})
	case "/v1/images/generations":
		var input struct {
			Model    string
			N        int
			Priority int
			Prompt   string
		}
		input.N = 1
		_ = json.NewDecoder(r.Body).Decode(&input)
		s.mu.Lock()
		e := s.route(input.Model, input.Priority)
		request := &simRequest{priority: input.Priority, n: input.N, arrived: s.now(), images: make(chan int, input.N), account: input.Prompt}
		for range input.N {
			request.left = append(request.left, e.seconds)
		}
		at := len(e.queue)
		for at > 0 && !e.queue[at-1].admitted && e.queue[at-1].priority < request.priority {
			at--
		}
		e.queue = slices.Insert(e.queue, at, request)
		if !s.busy {
			s.busy, s.first = true, s.now()
		}
		s.mu.Unlock()
		w.Header().Set("Content-Type", "text/event-stream")
		for {
			select {
			case index, ok := <-request.images:
				if !ok {
					_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
					return
				}
				payload, _ := json.Marshal(map[string]any{"type": "image_generation.completed", "b64_json": simPicture,
					"output_format": "png", "size": "8x8", "index": index, "model": e.name})
				_, _ = fmt.Fprintf(w, "event: image_generation.completed\ndata: %s\n\n", payload)
				_ = http.NewResponseController(w).Flush()
			case <-r.Context().Done():
				s.mu.Lock()
				e.queue = slices.DeleteFunc(e.queue, func(other *simRequest) bool { return other == request })
				s.mu.Unlock()
				return
			}
		}
	default:
		http.NotFound(w, r)
	}
}

var simPicture = func() string {
	var buffer bytes.Buffer
	_ = png.Encode(&buffer, image.NewGray(image.Rect(0, 0, 8, 8)))
	return base64.StdEncoding.EncodeToString(buffer.Bytes())
}()

// simLayout is a Radiance configuration: its cards, models and pools.
type simLayout struct {
	name    string
	cards   int
	engines []simEngine
	pools   []simPool
}

// Measured on Venus (see the queue design): an image of ~1 MP takes ~8 s on one card and ~4 s
// on a two-card member set up for speed; a member loads in ~8 s.
var simLayouts = []simLayout{
	{"Venus, backlog member set", 2, []simEngine{{name: "img-fast", tp: 2, seconds: 4, lanes: 4}, {name: "img-1card", tp: 1, seconds: 8, lanes: 4},
		{name: "other", tp: 1, seconds: 8, lanes: 4}, {name: "third", tp: 1, seconds: 8, lanes: 4}, {name: "video", tp: 1, seconds: 240, lanes: 1}},
		[]simPool{{name: "img", members: []string{"img-fast", "img-1card"}, backlog: "img-fast"}}},
	{"Venus, no backlog member", 2, []simEngine{{name: "img-fast", tp: 2, seconds: 4, lanes: 4}, {name: "img-1card", tp: 1, seconds: 8, lanes: 4},
		{name: "other", tp: 1, seconds: 8, lanes: 4}, {name: "third", tp: 1, seconds: 8, lanes: 4}, {name: "video", tp: 1, seconds: 240, lanes: 1}},
		[]simPool{{name: "img", members: []string{"img-fast", "img-1card"}}}},
	{"One GPU, no pools", 1, []simEngine{{name: "img", tp: 1, seconds: 8, lanes: 4}, {name: "other", tp: 1, seconds: 8, lanes: 4},
		{name: "third", tp: 1, seconds: 8, lanes: 4}, {name: "video", tp: 1, seconds: 240, lanes: 1}}, nil},
	{"Two GPUs, balanced pool of copies", 2, []simEngine{{name: "img-a", tp: 1, seconds: 8, lanes: 4}, {name: "img-b", tp: 1, seconds: 8, lanes: 4},
		{name: "other", tp: 1, seconds: 8, lanes: 4}, {name: "third", tp: 1, seconds: 8, lanes: 4}, {name: "video", tp: 1, seconds: 240, lanes: 1}},
		[]simPool{{name: "img", members: []string{"img-a", "img-b"}, balance: true}}},
}

// simJob is one job a use case admits: at seconds after the start, with the batch before it when
// batch is set.
type simJob struct {
	at      float64
	model   string
	account string
	dream   bool
	batch   bool
}

func repeat(n int, job simJob) []simJob {
	jobs := make([]simJob, n)
	for i := range jobs {
		jobs[i] = job
		jobs[i].batch = i > 0
	}
	return jobs
}

var simCases = []struct {
	name  string
	jobs  []simJob
	watch string // the account whose first result the case reports
}{
	{"Single generate", []simJob{{model: "img", account: "a"}}, "a"},
	{"Burst of 20, one model", repeat(20, simJob{model: "img", account: "a"}), "a"},
	{"Burst of 20 while another model runs", append([]simJob{{model: "other", account: "a"}},
		repeat(20, simJob{at: 0.5, model: "img", account: "a"})...), "a"},
	{"4 jobs across 2 models", []simJob{{model: "img", account: "a"}, {model: "other", account: "a", batch: true},
		{model: "img", account: "a", batch: true}, {model: "other", account: "a", batch: true}}, "a"},
	{"Long video and 8 images", append([]simJob{{model: "video", account: "a"}}, repeat(8, simJob{at: 0.5, model: "img", account: "a"})...), "a"},
	{"Compare across 3 models", []simJob{{model: "img", account: "a"}, {model: "other", account: "a", batch: true},
		{model: "third", account: "a", batch: true}}, "a"},
	{"Two accounts: 20 then 1", append(repeat(20, simJob{model: "img", account: "a"}), simJob{at: 1, model: "img", account: "b"}), "b"},
	{"Dream backlog, then own work", append(repeat(4, simJob{model: "img", account: "dream", dream: true}),
		simJob{at: 1, model: "img", account: "a"}), "a"},
}

// TestQueueSimulation reports, for each use case on each Radiance layout, when the watched
// account's first image and the last image arrive and how much card time sat idle, through the real
// queue and Radiance provider against a simulated Radiance. It runs only with
// STUDIO_QUEUE_SIMULATION=1, as it takes about a minute and reports rather than checks.
func TestQueueSimulation(t *testing.T) {
	if os.Getenv("STUDIO_QUEUE_SIMULATION") == "" {
		t.Skip("set STUDIO_QUEUE_SIMULATION=1 to run the queue simulation")
	}
	t.Logf("| Layout | Use case | First result (s) | All done (s) | Card time idle |")
	t.Logf("|---|---|---|---|---|")
	for _, layout := range simLayouts {
		for _, use := range simCases {
			first, total, idle := simulate(t, layout, use.jobs, use.watch)
			t.Logf("| %s | %s | %.0f | %.0f | %.0f%% |", layout.name, use.name, first, total, idle)
		}
	}
}

func simulate(t *testing.T, layout simLayout, jobs []simJob, watch string) (first, total, idle float64) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	sim := &simRadiance{cards: layout.cards, load: 8, engines: map[string]*simEngine{}, pools: map[string]*simPool{}, results: map[string][]float64{}}
	for _, e := range layout.engines {
		engine := e
		engine.state = "cold"
		sim.engines[e.name] = &engine
		sim.order = append(sim.order, e.name)
	}
	for _, p := range layout.pools {
		sim.pools[p.name] = &p
	}
	server := httptest.NewServer(sim)
	defer server.Close()
	dir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	hub := events.New()
	files, err := media.New(filepath.Join(dir, "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	q := queue.New(ctx, db, files, hub, queue.RadianceProviders(radiance.New(server.URL, ""), simSecond))
	defer q.Wait()
	defer cancel()
	accounts := map[string]store.Account{}
	for _, job := range jobs {
		if job.account == "dream" {
			job.account = "a"
		}
		if _, ok := accounts[job.account]; !ok {
			if accounts[job.account], err = db.Account(ctx, job.account, job.account); err != nil {
				t.Fatal(err)
			}
		}
	}
	sim.start = time.Now()
	sim.last = 0
	go sim.run(ctx)
	admitted := []store.Job{}
	for i := 0; i < len(jobs); {
		batch := []store.Job{}
		owner := jobs[i].account
		if owner == "dream" {
			owner = "a"
		}
		if wait := time.Duration(jobs[i].at*float64(simSecond)) - time.Since(sim.start); wait > 0 {
			time.Sleep(wait)
		}
		for j, start := i, i; j < len(jobs) && (j == start || jobs[j].batch); j++ {
			origin := ""
			if jobs[j].dream {
				origin = "dream"
			}
			batch = append(batch, store.Job{Kind: "image", Model: jobs[j].model, Origin: origin,
				Request: fmt.Appendf(nil, `{"prompt":%q}`, jobs[j].account)})
			i = j + 1
		}
		if err := q.AdmitBatch(ctx, accounts[owner], batch, nil); err != nil {
			t.Fatal(err)
		}
		admitted = append(admitted, batch...)
	}
	deadline := time.Now().Add(time.Minute)
	for _, job := range admitted {
		for {
			done, err := db.Job(ctx, job.AccountID, job.ID)
			if err != nil {
				t.Fatal(err)
			}
			if done.Status == "done" {
				break
			}
			if done.Status == "failed" || time.Now().After(deadline) {
				t.Fatalf("job %d on %s didn't finish: %s %s", job.ID, job.Model, done.Status, done.Error)
			}
			time.Sleep(time.Millisecond)
		}
	}
	sim.mu.Lock()
	defer sim.mu.Unlock()
	first = math.Inf(1)
	for _, at := range sim.results[watch] {
		first = min(first, at)
	}
	for _, times := range sim.results {
		for _, at := range times {
			total = max(total, at)
		}
	}
	for _, point := range sim.idles {
		if point[0] <= total {
			idle = point[1]
		}
	}
	return first, total, 100 * idle / (float64(layout.cards) * (total - sim.first))
}
