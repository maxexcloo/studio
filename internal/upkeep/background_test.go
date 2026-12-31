package upkeep

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

func TestBackoffGrowsCapsAndHonoursRetryAfter(t *testing.T) {
	busy := &radiance.HTTPError{Status: 429}
	b := Backoff{Min: 20 * time.Second, Max: 5 * time.Minute, jitter: func() float64 { return 0 }}
	var delays []time.Duration
	for range 6 {
		delays = append(delays, b.Fail(busy))
	}
	want := []time.Duration{20 * time.Second, 40 * time.Second, 80 * time.Second, 160 * time.Second, 5 * time.Minute, 5 * time.Minute}
	for i := range want {
		if delays[i] != want[i] {
			t.Fatalf("delays %v, want %v", delays, want)
		}
	}
	b.jitter = func() float64 { return 0.99 }
	if delay := b.Fail(busy); delay < 4*time.Minute || delay >= 5*time.Minute {
		t.Fatalf("jitter took %v off the cap", 5*time.Minute-delay)
	}
	if delay := b.Fail(&radiance.HTTPError{Status: 503, RetryAfter: 10 * time.Minute}); delay != 10*time.Minute {
		t.Fatalf("Retry-After ignored: %v", delay)
	}
	if !b.Reset() || b.Reset() || b.Fail(busy) > 20*time.Second {
		t.Fatal("a reset did not start again from Min")
	}
}

func TestWindowCrossesMidnight(t *testing.T) {
	w := Window{From: 22 * time.Hour, To: 6 * time.Hour, Location: time.UTC}
	for hour, open := range map[int]bool{21: false, 22: true, 2: true, 6: false, 12: false} {
		if w.Open(time.Date(2026, 12, 6, hour, 0, 0, 0, time.UTC)) != open {
			t.Fatalf("window open at %02d:00 should be %v", hour, open)
		}
	}
	if !(Window{}).Open(time.Now()) {
		t.Fatal("no window should mean any time")
	}
	for hour, want := range map[int]int{12: 22, 23: 0, 2: 0} {
		next := w.Next(time.Date(2026, 12, 6, hour, 0, 0, 0, time.UTC))
		if hour == 12 && next.Hour() != want || hour == 12 && next.Day() != 6 {
			t.Fatalf("window after %02d:00 opens at %v", hour, next)
		}
		if hour != 12 && !next.IsZero() {
			t.Fatalf("window open at %02d:00 has no next opening: %v", hour, next)
		}
	}
	if next := (Window{From: time.Hour, To: 2 * time.Hour, Location: time.UTC}).Next(time.Date(2026, 12, 6, 5, 0, 0, 0, time.UTC)); next.Day() != 7 || next.Hour() != 1 {
		t.Fatalf("window opens tomorrow at %v", next)
	}
}

func TestVisionRunsOutsideTheWindowOnceStudioIsIdle(t *testing.T) {
	b := New(nil, Window{From: 1 * time.Hour, To: 2 * time.Hour, Location: time.UTC}, 60)
	now := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
	b.now = func() time.Time { return now }
	b.SetIdle(15 * time.Minute)
	b.Touch()
	if b.open(now.Add(14*time.Minute), Captions) {
		t.Fatal("vision work ran while Studio was in use")
	}
	if !b.open(now.Add(15*time.Minute), Captions) {
		t.Fatal("vision work waited for the window although Studio was idle")
	}
	b.SetIdle(0)
	if b.open(now.Add(time.Hour), Captions) {
		t.Fatal("no idle time should keep vision work to the window")
	}
}

func fastBackground(t *testing.T, fleet *radiancefake.Fleet) (*Background, *radiance.Client) {
	server := httptest.NewServer(radiancefake.WithFleet(fleet))
	t.Cleanup(server.Close)
	client := radiance.New(server.URL, "fixture")
	b := New(client.FleetLoad, Window{}, 60000)
	b.poll = 5 * time.Millisecond
	for _, lane := range []*lane{&b.embeds, &b.rest} {
		lane.backoff.Min, lane.backoff.Max = 5*time.Millisecond, 20*time.Millisecond
	}
	return b, client
}

func embed(client *radiance.Client) func(context.Context) error {
	return func(ctx context.Context) error {
		_, err := client.Embed(ctx, radiancefake.EmbedModel, []string{"gum trees"})
		return err
	}
}

func TestBackgroundSendsOneRequestAtATime(t *testing.T) {
	fleet := &radiancefake.Fleet{Delay: 10 * time.Millisecond}
	b, client := fastBackground(t, fleet)
	var workers sync.WaitGroup
	for i := range 6 {
		workers.Go(func() {
			if err := b.Do(t.Context(), []Work{Vision, Text}[i%2], radiancefake.EmbedModel, embed(client)); err != nil {
				t.Error(err)
			}
		})
	}
	workers.Wait()
	if served, peak := fleet.Served(); served != 6 || peak != 1 {
		t.Fatalf("served %d with %d at once", served, peak)
	}
}

// A caption can take a minute, which vectors don't wait out, nor their backoff vision's; vision work
// goes beside an embedding, which takes a moment.
func TestEmbeddingsAndVisionWorkGoApart(t *testing.T) {
	embedding := radiance.FleetModel{ID: "embed", State: "resident"}
	b := New(func(context.Context) (radiance.Fleet, error) {
		return radiance.Fleet{Models: []radiance.FleetModel{embedding, {ID: "vision", State: "resident"}}}, nil
	}, Window{}, 60000)
	within, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	if err := b.Do(within, Vision, "vision", func(context.Context) error {
		return b.Do(within, Embedding, "embed", func(context.Context) error { return nil })
	}); err != nil {
		t.Fatalf("an embedding waited for vision work: %v", err)
	}
	embedding.InFlight = 1
	if wait, why, _ := b.check(t.Context(), Vision, "vision"); wait != 0 {
		t.Fatalf("vision work waits because %q", why)
	}
	if err := b.Do(within, Vision, "vision", func(context.Context) error { return &radiance.HTTPError{Status: 503} }); !radiance.Busy(err) {
		t.Fatal(err)
	}
	if wait, _ := b.wait(t.Context(), Vision); wait < 10*time.Second {
		t.Fatalf("vision work goes again in %v", wait)
	}
	if wait, _ := b.wait(t.Context(), Embedding); wait > time.Second {
		t.Fatalf("an embedding waits %v for vision's backoff", wait)
	}
}

func TestBackgroundUsesOnlyResidentModelsWhileNothingWaits(t *testing.T) {
	fleet := &radiancefake.Fleet{}
	b, client := fastBackground(t, fleet)
	held := func(model string) {
		t.Helper()
		waited, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
		defer cancel()
		if err := b.Do(waited, Embedding, model, embed(client)); !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("background work went to %s: %v", model, err)
		}
	}
	if err := b.Do(t.Context(), Embedding, radiancefake.EmbedModel, embed(client)); err != nil {
		t.Fatal(err)
	}
	// A parked, cold or missing model would have to load, so no request is sent to it.
	held("fixture-parked")
	held("fixture-video")
	held("fixture-missing")
	// While another model waits for room, background work leaves the cards to it.
	fleet.Busy(0, 2)
	held(radiancefake.EmbedModel)
	// A request running elsewhere holds vision work but not embeddings.
	fleet.Busy(1, 0)
	vision := make(chan error, 1)
	go func() { vision <- b.Do(t.Context(), Vision, radiancefake.ChatModel, embed(client)) }()
	if err := b.Do(t.Context(), Embedding, radiancefake.EmbedModel, embed(client)); err != nil {
		t.Fatal(err)
	}
	if served, _ := fleet.Served(); served != 2 {
		t.Fatalf("background work reached a model that wasn't ready: %d served", served)
	}
	fleet.Busy(0, 0)
	if err := <-vision; err != nil {
		t.Fatal(err)
	}
}

func TestBackgroundLoadsAnEmbeddingModelOnlyWhenThatEvictsNothing(t *testing.T) {
	fleet := &radiancefake.Fleet{}
	b, client := fastBackground(t, fleet)
	sent := func(work Work, model string) bool {
		t.Helper()
		before, _ := fleet.Served()
		waited, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
		defer cancel()
		err := b.Do(waited, work, model, embed(client))
		after, _ := fleet.Served()
		if err != nil && !errors.Is(err, context.DeadlineExceeded) {
			t.Fatal(err)
		}
		return after > before
	}
	// A parked embedding model loads when everything is idle and a card has room for it, however long the
	// request then takes.
	fleet.Room("parked", 3<<30, false)
	if err := b.Do(t.Context(), Embedding, radiancefake.EmbedModel, embed(client)); err != nil {
		t.Fatalf("an idle fleet with room didn't load the embedding model: %v", err)
	}
	// It loads into memory a resident two-card model leaves, too.
	fleet.Room("parked", 3<<30, true)
	if !sent(Embedding, radiancefake.EmbedModel) {
		t.Fatal("didn't load the embedding model beside a two-card model")
	}
	fleet.Room("cold", 2<<30, false)
	if sent(Embedding, radiancefake.EmbedModel) {
		t.Fatal("loaded the embedding model without room on a card")
	}
	fleet.Room("parked", 3<<30, false)
	fleet.Busy(1, 0)
	if !sent(Embedding, radiancefake.EmbedModel) {
		t.Fatal("didn't load the embedding model beside a running one that leaves it room")
	}
	fleet.Room("parked", 2<<30, false)
	if sent(Embedding, radiancefake.EmbedModel) {
		t.Fatal("loaded the embedding model beside a running one without room to spare")
	}
	// Only embeddings load this way; captions and other work stay with resident models.
	fleet.Busy(0, 0)
	if sent(Vision, "fixture-parked") || sent(Text, "fixture-parked") {
		t.Fatal("background work other than embeddings loaded a model")
	}
}

// Dream keeps a clip running on every GPU, so an embedding model goes beside one, but only into memory Radiance says is
// free, with some to spare, and never while anything waits for room or loads. Vision work never does.
func TestEmbeddingsLoadBesideARunThatLeavesThemRoom(t *testing.T) {
	const gib = 1 << 30
	running := radiance.FleetModel{ID: "clip", State: "resident", TP: 2, InFlight: 1}
	waiting, adapter := running, running
	waiting.Waiting, adapter.Adapter = 1, true
	for _, c := range []struct {
		name   string
		work   Work
		charge int64
		free   []int64
		others []radiance.FleetModel
		goes   bool
	}{
		{"with room on one card", Embedding, 2 * gib, []int64{0, 3 * gib}, []radiance.FleetModel{running}, true},
		{"without room", Embedding, 2 * gib, []int64{gib, gib}, []radiance.FleetModel{running}, false},
		{"with no more than it needs", Embedding, 2 * gib, []int64{2 * gib}, []radiance.FleetModel{running}, false},
		{"with no more than it needs beside an adapter", Embedding, 2 * gib, []int64{2 * gib}, []radiance.FleetModel{adapter}, true},
		{"too large for the room", Embedding, 4 * gib, []int64{3 * gib}, []radiance.FleetModel{running}, false},
		{"before its charge is known", Embedding, 0, []int64{3 * gib}, []radiance.FleetModel{running}, true},
		{"while a request waits", Embedding, 2 * gib, []int64{9 * gib}, []radiance.FleetModel{waiting}, false},
		{"while another model loads", Embedding, 2 * gib, []int64{9 * gib}, []radiance.FleetModel{running, {ID: "next", State: "loading"}}, false},
		{"for vision work", Vision, 2 * gib, []int64{9 * gib}, []radiance.FleetModel{running}, false},
		{"for text", Text, 2 * gib, []int64{9 * gib}, []radiance.FleetModel{running}, false},
	} {
		fleet := radiance.Fleet{Models: append([]radiance.FleetModel{{ID: "small", State: "cold", Charge: c.charge}}, c.others...)}
		for _, free := range c.free {
			fleet.Cards = append(fleet.Cards, radiance.FleetCard{FreeBytes: free})
		}
		b := New(func(context.Context) (radiance.Fleet, error) { return fleet, nil }, Window{}, 60)
		if wait, why, _ := b.check(t.Context(), c.work, "small"); (wait == 0) != c.goes {
			t.Errorf("%s: waits %v because %q", c.name, wait, why)
		}
	}
}

// Upkeep's own turn loads nothing beside a model at work either, while one already open goes as ever.
func TestUpkeepsTurnLoadsNothingBesideAModelAtWork(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		state    string
		inFlight int
		goes     bool
	}{"idle": {"cold", 0, true}, "at work": {"cold", 1, false}, "parked, at work": {"parked", 1, false}, "open, at work": {"resident", 1, true}} {
		b := New(func(context.Context) (radiance.Fleet, error) {
			return radiance.Fleet{Models: []radiance.FleetModel{{ID: "embed", State: c.state}, {ID: "clip", State: "resident", TP: 2, InFlight: c.inFlight}}, Cards: []radiance.FleetCard{{}, {}}}, nil
		}, Window{}, 60)
		b.release = func() {}
		if wait, why, _ := b.check(t.Context(), Embedding, "embed"); (wait == 0) != c.goes {
			t.Errorf("%s: waits %v, %q", name, wait, why)
		}
	}
}

// Inside the window vision work loads its model in place of idle ones, but not of running or waiting ones.
func TestVisionLoadsInPlaceOfIdleModelsInsideTheWindow(t *testing.T) {
	window := Window{From: time.Hour, To: 7 * time.Hour, Location: time.UTC}
	idle := radiance.FleetModel{ID: "image", State: "resident", TP: 2}
	running, waiting := idle, idle
	running.InFlight, waiting.Waiting = 1, 1
	for _, c := range []struct {
		name   string
		window Window
		hour   int
		work   Work
		other  radiance.FleetModel
		goes   bool
	}{
		{"inside the window", window, 2, Vision, idle, true},
		{"beside a running model", window, 2, Vision, running, false},
		{"beside a model waited for", window, 2, Vision, waiting, false},
		{"once idle outside the window", window, 12, Vision, idle, false},
		{"without a window", Window{}, 2, Vision, idle, false},
		{"for an embedding", window, 2, Embedding, idle, false},
		{"for text", window, 2, Text, idle, false},
	} {
		b := New(func(context.Context) (radiance.Fleet, error) {
			return radiance.Fleet{Models: []radiance.FleetModel{{ID: "small", State: "cold"}, c.other}, Cards: []radiance.FleetCard{{}, {}}}, nil
		}, c.window, 60)
		b.now = func() time.Time { return time.Date(2026, 12, 6, c.hour, 0, 0, 0, time.UTC) }
		if wait, why, _ := b.check(t.Context(), c.work, "small"); (wait == 0) != c.goes {
			t.Errorf("%s: waits %v because %q", c.name, wait, why)
		}
	}
}

func TestBackgroundBacksOffWhileRadianceIsFull(t *testing.T) {
	fleet := &radiancefake.Fleet{}
	b, client := fastBackground(t, fleet)
	fleet.Full(true, 7)
	err := b.Do(t.Context(), Embedding, radiancefake.EmbedModel, embed(client))
	var response *radiance.HTTPError
	if !errors.As(err, &response) || !radiance.Busy(err) || response.RetryAfter != 7*time.Second {
		t.Fatalf("admission refusal: %v", err)
	}
	if wait, _ := b.wait(t.Context(), Embedding); wait < 6*time.Second {
		t.Fatalf("Retry-After ignored: next request in %v", wait)
	}
	fleet.Full(true, 0)
	b.embeds.until = time.Time{}
	for range 3 {
		b.Do(t.Context(), Embedding, radiancefake.EmbedModel, embed(client))
	}
	if b.embeds.backoff.step != b.embeds.backoff.Max {
		t.Fatalf("backoff at %v after four refusals, want the cap", b.embeds.backoff.step)
	}
	fleet.Full(false, 0)
	if err := b.Do(t.Context(), Embedding, radiancefake.EmbedModel, embed(client)); err != nil || b.embeds.backoff.step != 0 {
		t.Fatalf("an answer did not end the backoff: %v %v", err, b.embeds.backoff.step)
	}
}

func TestBackgroundWaitsForTheFleet(t *testing.T) {
	b := New(func(context.Context) (radiance.Fleet, error) { return radiance.Fleet{}, errors.New("403") }, Window{From: time.Hour, To: 2 * time.Hour, Location: time.UTC}, 6)
	b.now = func() time.Time { return time.Date(2026, 12, 6, 0, 30, 0, 0, time.UTC) }
	if wait, _ := b.wait(t.Context(), Vision); wait == 0 {
		t.Fatal("the window should hold vision work")
	}
	if wait, _ := b.wait(t.Context(), Embedding); wait != 0 {
		t.Fatal("the window should hold only vision work")
	}
	// Without the fleet Studio can't tell a model is resident, so nothing is asked.
	waited, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	called := false
	if err := b.Do(waited, Embedding, radiancefake.EmbedModel, func(context.Context) error { called = true; return nil }); !errors.Is(err, context.DeadlineExceeded) || called {
		t.Fatalf("background work went without the fleet: %v", err)
	}
}

func TestBackgroundSaysWhatItWaitsFor(t *testing.T) {
	for _, other := range []radiance.FleetModel{{ID: "big", State: "loading"}, {ID: "big", State: "waiting", Waiting: 1, WaitingFor: "accelerator"}} {
		b := New(func(context.Context) (radiance.Fleet, error) {
			return radiance.Fleet{Models: []radiance.FleetModel{{ID: "small", State: "resident"}, other}}, nil
		}, Window{}, 60)
		if _, why, _ := b.check(t.Context(), Embedding, "small"); why != strings.TrimSuffix("big is "+other.State+" for "+other.WaitingFor, " for ") {
			t.Errorf("waits because %q", why)
		}
	}
}

// A model that failed to load holds nobody else's work, though a request still waits for it.
func TestBackgroundGoesPastAModelThatFailedToLoad(t *testing.T) {
	// A model that failed to load holds nobody else's work, though a request still waits for it.
	b := New(func(context.Context) (radiance.Fleet, error) {
		return radiance.Fleet{Models: []radiance.FleetModel{{ID: "small", State: "resident"}, {ID: "big", State: "failed", ErrorCode: "insufficient_memory", Waiting: 1}}}, nil
	}, Window{}, 60)
	if wait, why, _ := b.check(t.Context(), Text, "small"); wait != 0 {
		t.Fatalf("waits because %q", why)
	}
}

// Vision background work waits when the vision model itself is running a request.
func TestBackgroundVisionWaitsWhileTargetModelRuns(t *testing.T) {
	b := New(func(context.Context) (radiance.Fleet, error) {
		return radiance.Fleet{Models: []radiance.FleetModel{{ID: "vision", State: "resident", InFlight: 1}}}, nil
	}, Window{}, 60)
	if wait, why, _ := b.check(t.Context(), Vision, "vision"); wait == 0 || why != "vision is running" {
		t.Fatalf("vision did not yield to in-flight request: wait=%v why=%q", wait, why)
	}
	if wait, why, _ := b.check(t.Context(), Text, "vision"); wait != 0 {
		t.Fatalf("text waited for in-flight request: wait=%v why=%q", wait, why)
	}
}

// Background chat waits behind what people wait for in Radiance's queue.
func TestBackgroundChatAsksForLowerPriority(t *testing.T) {
	var bodies []string
	var mu sync.Mutex
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		mu.Lock()
		bodies = append(bodies, string(data))
		mu.Unlock()
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	}))
	t.Cleanup(server.Close)
	client := radiance.New(server.URL, "fixture")
	ask := func(ctx context.Context) error {
		_, err := asking.Ask(ctx, client, "chat", []radiance.ChatMessage{{Role: "user", Content: "hi"}}, nil, nil)
		return err
	}
	if err := ask(t.Context()); err != nil {
		t.Fatal(err)
	}
	b := &Background{rest: newLane(), held: map[heldKey]string{}, now: time.Now, load: func(context.Context) (radiance.Fleet, error) {
		return radiance.Fleet{Models: []radiance.FleetModel{{ID: "chat", State: "resident"}}}, nil
	}}
	if err := b.Do(t.Context(), Text, "chat", ask); err != nil {
		t.Fatal(err)
	}
	if len(bodies) != 2 || strings.Contains(bodies[0], `"priority"`) || !strings.Contains(bodies[1], `"priority":-1`) {
		t.Fatalf("chat bodies: %v", bodies)
	}
}

// An embedding model loads where a card has room for what Radiance says it holds, once known.
func TestEmbeddingRoomFollowsTheModelsCharge(t *testing.T) {
	for _, c := range []struct {
		charge, free int64
		fits         bool
	}{
		{1 << 30, 3 << 29, true},  // 1 GiB into 1.5 GiB free, under the 2.5 GiB guess
		{4 << 30, 3 << 30, false}, // 4 GiB into 3 GiB free
		{0, 3 << 30, true},        // unknown until it first loads: 2.5 GiB will do
		{0, 2 << 30, false},
	} {
		m := radiance.FleetModel{ID: "embed", State: "cold", Charge: c.charge}
		if got := room(radiance.Fleet{Models: []radiance.FleetModel{m}, Cards: []radiance.FleetCard{{FreeBytes: c.free}}}, m, Embedding); got != c.fits {
			t.Errorf("charge %d into %d free: %v", c.charge, c.free, got)
		}
	}
}

func TestBackgroundWakesImmediatelyAndIsolatesTextServer(t *testing.T) {
	// TextServer models are not blocked by activity on the media server.
	b := New(func(context.Context) (radiance.Fleet, error) {
		return radiance.Fleet{Models: []radiance.FleetModel{
			{ID: "flux", State: "resident", InFlight: 1, TextServer: false},
			{ID: "vision", State: "resident", TextServer: true},
		}}, nil
	}, Window{}, 60)
	if wait, why, _ := b.check(t.Context(), Vision, "vision"); wait != 0 {
		t.Fatalf("text-server vision waited on media-server activity: wait=%v why=%q", wait, why)
	}

	// Wake unblocks a fleet-waiting worker immediately without waiting for poll.
	var busy bool
	var mu sync.Mutex
	busy = true
	b2 := New(func(context.Context) (radiance.Fleet, error) {
		mu.Lock()
		defer mu.Unlock()
		inFlight := 0
		if busy {
			inFlight = 1
		}
		return radiance.Fleet{Models: []radiance.FleetModel{{ID: "vision", State: "resident", InFlight: inFlight}}}, nil
	}, Window{}, 6000)
	b2.poll = 5 * time.Second
	done := make(chan error, 1)
	go func() {
		done <- b2.Do(t.Context(), Vision, "vision", func(context.Context) error { return nil })
	}()
	time.Sleep(25 * time.Millisecond)
	mu.Lock()
	busy = false
	mu.Unlock()
	b2.Wake()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Do after Wake: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("Background.Do did not wake promptly after Wake()")
	}
}

func TestWindowLastClose(t *testing.T) {
	t.Parallel()
	sydney, err := time.LoadLocation("Australia/Sydney")
	if err != nil {
		t.Fatal(err)
	}
	day := func(d, hour int) time.Time { return time.Date(2026, 3, d, hour, 0, 0, 0, sydney) }
	window := Window{From: time.Hour, To: 7 * time.Hour, Location: sydney}
	for _, test := range []struct {
		window    Window
		now, want time.Time
	}{
		{window, day(5, 9), day(5, 7)},
		{window, day(5, 7), day(5, 7)},
		// While the window is open, the last close was yesterday's.
		{window, day(5, 3), day(4, 7)},
		{Window{From: 22 * time.Hour, To: 6 * time.Hour, Location: sydney}, day(5, 23), day(5, 6)},
		{window: Window{}, now: day(5, 9)},
	} {
		got := test.window.lastClose(test.now)
		if test.window.From == test.window.To {
			local := test.now.In(time.Local)
			test.want = time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, time.Local)
		}
		if !got.Equal(test.want) {
			t.Errorf("%v at %v: closed %v, want %v", test.window, test.now, got, test.want)
		}
	}
}

// The night ends once both Upkeep's and Dream's hours have, whichever closes last.
func TestLastCloseWaitsForUpkeepAndDream(t *testing.T) {
	t.Parallel()
	hours := func(from, to int) Window {
		return Window{From: time.Duration(from) * time.Hour, To: time.Duration(to) * time.Hour, Location: time.UTC}
	}
	for _, test := range []struct {
		upkeep, dream      Window
		now, day, wantHour int
	}{
		{hours(1, 7), hours(0, 0), 8, 5, 7},
		{hours(0, 0), hours(22, 9), 10, 5, 9},
		// Dream goes on past Upkeep, so the night before is the last to have ended.
		{hours(1, 7), hours(22, 9), 8, 4, 9},
		{hours(1, 7), hours(22, 9), 10, 5, 9},
		{hours(1, 7), hours(22, 5), 6, 4, 7},
		{hours(1, 7), hours(20, 23), 0, 4, 7},
		{hours(1, 7), hours(20, 23), 8, 5, 7},
	} {
		b := New(nil, test.upkeep, 60)
		b.now = func() time.Time { return time.Date(2026, 3, 5, test.now, 0, 0, 0, time.UTC) }
		if got, want := b.LastClose(test.dream), time.Date(2026, 3, test.day, test.wantHour, 0, 0, 0, time.UTC); !got.Equal(want) {
			t.Errorf("Upkeep %v and Dream %v at %d: closed %v, want %v", test.upkeep, test.dream, test.now, got, want)
		}
	}
}

// Inside Upkeep's hours a request Dream's runs keep out holds Dream, goes on in order with what else
// waits, and gives Dream the fleet back once nothing does. Outside them it never holds Dream.
func TestUpkeepTakesATurnBeforeDream(t *testing.T) {
	var mu sync.Mutex
	hour, dreaming, holds := 12, true, 0
	b := New(func(context.Context) (radiance.Fleet, error) {
		mu.Lock()
		defer mu.Unlock()
		dream := radiance.FleetModel{ID: "dream", State: "resident", TP: 2}
		if dreaming {
			dream.InFlight = 1
		}
		return radiance.Fleet{Models: []radiance.FleetModel{{ID: "vision", State: "cold"}, {ID: "embed", State: "cold"}, dream}, Cards: []radiance.FleetCard{{}, {}}}, nil
	}, Window{From: time.Hour, To: 7 * time.Hour, Location: time.UTC}, 6000)
	started := time.Now()
	b.now = func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		return time.Date(2026, 12, 6, hour, 0, 0, 0, time.UTC).Add(time.Since(started))
	}
	b.poll = 60 * time.Millisecond
	released := make(chan struct{})
	b.Between = func(context.Context) (func(), bool) {
		mu.Lock()
		defer mu.Unlock()
		dreaming = false
		holds++
		return func() {
			mu.Lock()
			dreaming = true
			mu.Unlock()
			close(released)
		}, true
	}
	var went []Task
	var asked sync.WaitGroup
	for task, job := range map[Task]string{Captions: "caption", DreamReviews: "quality", Embeddings: "embed"} {
		work, model := Vision, "vision"
		if task == Embeddings {
			work, model = Embedding, "embed"
		}
		asked.Go(func() {
			if err := b.Do(asking.WithJob(t.Context(), job), work, model, func(context.Context) error {
				mu.Lock()
				went = append(went, task)
				mu.Unlock()
				return nil
			}); err != nil {
				t.Error(err)
			}
		})
	}
	time.Sleep(150 * time.Millisecond)
	mu.Lock()
	early := holds + len(went)
	hour = 2
	mu.Unlock()
	if early != 0 {
		t.Error("Upkeep held Dream or ran outside its hours")
	}
	asked.Wait()
	<-released
	mu.Lock()
	defer mu.Unlock()
	if holds != 1 || !slices.Equal(went, []Task{Embeddings, DreamReviews, Captions}) {
		t.Fatalf("held Dream %d times and ran %v", holds, went)
	}
}

// A review that read the fleet just as another request's turn held Dream back still waits for
// embeddings, which the turn puts first.
func TestAReviewNeverJumpsATurnThatBeganAsItReadTheFleet(t *testing.T) {
	var mu sync.Mutex
	dreaming := true
	var once sync.Once
	reading, held, reviewed := make(chan struct{}), make(chan struct{}), make(chan struct{})
	b := New(func(ctx context.Context) (radiance.Fleet, error) {
		if asking.Job(ctx) == "quality" {
			once.Do(func() { close(reading) })
			<-held
		}
		mu.Lock()
		defer mu.Unlock()
		dream := radiance.FleetModel{ID: "dream", State: "resident", TP: 2}
		if dreaming {
			dream.InFlight = 1
		}
		return radiance.Fleet{Models: []radiance.FleetModel{{ID: "vision", State: "cold"}, {ID: "embed", State: "cold"}, dream}, Cards: []radiance.FleetCard{{}, {}}}, nil
	}, Window{From: time.Hour, To: 7 * time.Hour, Location: time.UTC}, 6000)
	started := time.Now()
	b.now = func() time.Time { return time.Date(2026, 12, 6, 2, 0, 0, 0, time.UTC).Add(time.Since(started)) }
	b.poll = 60 * time.Millisecond
	b.Between = func(context.Context) (func(), bool) {
		mu.Lock()
		dreaming = false
		mu.Unlock()
		close(held)
		// Dream is held, but the turn has yet to begin: time enough for the review to go too early.
		select {
		case <-reviewed:
		case <-time.After(100 * time.Millisecond):
		}
		return func() {}, true
	}
	var went []Task
	var asked sync.WaitGroup
	ask := func(task Task, job string, work Work, model string, done func()) {
		asked.Go(func() {
			if err := b.Do(asking.WithJob(t.Context(), job), work, model, func(context.Context) error {
				mu.Lock()
				went = append(went, task)
				mu.Unlock()
				done()
				return nil
			}); err != nil {
				t.Error(err)
			}
		})
	}
	ask(DreamReviews, "quality", Vision, "vision", func() { close(reviewed) })
	<-reading
	ask(Embeddings, "embed", Embedding, "embed", func() {})
	asked.Wait()
	if !slices.Equal(went, []Task{Embeddings, DreamReviews}) {
		t.Fatalf("ran %v", went)
	}
}

// Catch Up opens the hours until nothing waits, and a model Radiance doesn't offer never holds Dream.
func TestCatchUpOpensTheHoursUntilNothingWaits(t *testing.T) {
	b := New(func(context.Context) (radiance.Fleet, error) {
		return radiance.Fleet{Models: []radiance.FleetModel{{ID: "vision", State: "cold"}}}, nil
	}, Window{From: time.Hour, To: 7 * time.Hour, Location: time.UTC}, 6000)
	b.now = func() time.Time { return time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC) }
	b.poll = 20 * time.Millisecond
	var held atomic.Int32
	b.Between = func(context.Context) (func(), bool) { held.Add(1); return func() {}, true }
	ctx := asking.WithJob(t.Context(), "caption")
	b.CatchUp()
	missing, cancel := context.WithTimeout(ctx, 10*time.Millisecond)
	defer cancel()
	if err := b.Do(missing, Vision, "gone", func(context.Context) error { return nil }); err == nil || held.Load() != 0 {
		t.Fatalf("a missing model held Dream: %v", err)
	}
	b.CatchUp()
	if err := b.Do(ctx, Vision, "vision", func(context.Context) error { return nil }); err != nil {
		t.Fatal(err)
	}
	for deadline := time.Now().Add(5 * time.Second); b.Due(Captions); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("still catching up with nothing left")
		}
	}
	if next := b.State(Captions, "vision").Next; next.Hour() != 1 || next.Day() != 7 {
		t.Fatalf("runs next at %v", next)
	}
	b.SetHours(Captions, Window{From: 11 * time.Hour, To: 13 * time.Hour, Location: time.UTC})
	if !b.Due(Captions) || b.Due(DreamReviews) {
		t.Fatal("captions' own hours should apply to captions alone")
	}
}

// A model that can't run at all is told apart from one waiting for another cause, so nothing waits
// behind it.
func TestCheckTellsAModelThatCannotRunFromOneThatWaits(t *testing.T) {
	small := func(state string) []radiance.FleetModel { return []radiance.FleetModel{{ID: "small", State: state}} }
	for name, c := range map[string]struct {
		models []radiance.FleetModel
		err    error
		stuck  bool
	}{
		"failed":     {models: small("failed"), stuck: true},
		"missing":    {models: []radiance.FleetModel{{ID: "other", State: "resident"}}, stuck: true},
		"unreadable": {err: errors.New("connection refused"), stuck: true},
		"cold":       {models: small("cold")},
		"loading":    {models: small("loading")},
		// The words end as a failed model's do, but it is only what another model waits for.
		"another": {models: append(small("resident"), radiance.FleetModel{ID: "big", State: "waiting", WaitingFor: "one that is failed"})},
	} {
		b := New(func(context.Context) (radiance.Fleet, error) { return radiance.Fleet{Models: c.models}, c.err }, Window{}, 6000)
		if wait, why, stuck := b.check(t.Context(), Text, "small"); wait == 0 || why == "" || stuck != c.stuck {
			t.Errorf("%s: waits %v for %q, stuck %v", name, wait, why, stuck)
		}
	}
}
