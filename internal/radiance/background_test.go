package radiance

import (
	"context"
	"errors"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/radiancefake"
)

func TestBackoffGrowsCapsAndHonoursRetryAfter(t *testing.T) {
	busy := &HTTPError{Status: 429}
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
	if delay := b.Fail(&HTTPError{Status: 503, RetryAfter: 10 * time.Minute}); delay != 10*time.Minute {
		t.Fatalf("Retry-After ignored: %v", delay)
	}
	if !b.Reset() || b.Reset() || b.Fail(busy) > 20*time.Second {
		t.Fatal("a reset did not start again from Min")
	}
}

func TestWindowCrossesMidnight(t *testing.T) {
	w := Window{From: 22 * time.Hour, To: 6 * time.Hour, Location: time.UTC}
	for hour, open := range map[int]bool{21: false, 22: true, 2: true, 6: false, 12: false} {
		if w.open(time.Date(2026, 12, 6, hour, 0, 0, 0, time.UTC)) != open {
			t.Fatalf("window open at %02d:00 should be %v", hour, open)
		}
	}
	if !(Window{}).open(time.Now()) {
		t.Fatal("no window should mean any time")
	}
}

func fastBackground(t *testing.T, fleet *radiancefake.Fleet) (*Background, *Client) {
	server := httptest.NewServer(radiancefake.WithFleet(fleet))
	t.Cleanup(server.Close)
	client := New(server.URL, "fixture")
	b := NewBackground(client.FleetLoad, Window{}, 60000)
	b.poll = 5 * time.Millisecond
	b.backoff.Min, b.backoff.Max = 5*time.Millisecond, 20*time.Millisecond
	return b, client
}

func embed(client *Client) func(context.Context) error {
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
			if err := b.Do(t.Context(), Work(i%2), radiancefake.EmbedModel, embed(client)); err != nil {
				t.Error(err)
			}
		})
	}
	workers.Wait()
	if served, peak := fleet.Served(); served != 6 || peak != 1 {
		t.Fatalf("served %d with %d at once", served, peak)
	}
}

func TestBackgroundWaitsOnlyForItsModel(t *testing.T) {
	fleet := &radiancefake.Fleet{}
	b, client := fastBackground(t, fleet)
	// Another client's request waits for room a video model never finds; embeddings go anyway.
	if err := b.Do(t.Context(), Embedding, radiancefake.EmbedModel, embed(client)); err != nil {
		t.Fatal(err)
	}
	fleet.Busy(1, 0)
	vision := make(chan error, 1)
	go func() { vision <- b.Do(t.Context(), Vision, radiancefake.ChatModel, embed(client)) }()
	// A request running elsewhere holds vision work but not embeddings.
	if err := b.Do(t.Context(), Embedding, radiancefake.EmbedModel, embed(client)); err != nil {
		t.Fatal(err)
	}
	fleet.Busy(0, 2)
	waited, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	// Requests waiting for a model hold its own work.
	if err := b.Do(waited, Embedding, radiancefake.ChatModel, embed(client)); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("joined a model's waiting requests: %v", err)
	}
	if served, _ := fleet.Served(); served != 2 {
		t.Fatalf("vision work ran on a busy fleet: %d served", served)
	}
	fleet.Busy(0, 0)
	if err := <-vision; err != nil {
		t.Fatal(err)
	}
}

func TestBackgroundBacksOffWhileRadianceIsFull(t *testing.T) {
	fleet := &radiancefake.Fleet{}
	b, client := fastBackground(t, fleet)
	fleet.Full(true, 7)
	err := b.Do(t.Context(), Embedding, radiancefake.EmbedModel, embed(client))
	var response *HTTPError
	if !errors.As(err, &response) || !Busy(err) || response.RetryAfter != 7*time.Second {
		t.Fatalf("admission refusal: %v", err)
	}
	if wait, _ := b.wait(Embedding); wait < 6*time.Second {
		t.Fatalf("Retry-After ignored: next request in %v", wait)
	}
	fleet.Full(true, 0)
	b.until = time.Time{}
	for range 3 {
		b.Do(t.Context(), Embedding, radiancefake.EmbedModel, embed(client))
	}
	if b.backoff.step != b.backoff.Max {
		t.Fatalf("backoff at %v after four refusals, want the cap", b.backoff.step)
	}
	fleet.Full(false, 0)
	if err := b.Do(t.Context(), Embedding, radiancefake.EmbedModel, embed(client)); err != nil || b.backoff.step != 0 {
		t.Fatalf("an answer did not end the backoff: %v %v", err, b.backoff.step)
	}
}

func TestBackgroundKeepsWindowAndRateWithoutTheFleet(t *testing.T) {
	b := NewBackground(func(context.Context) ([]FleetModel, error) { return nil, errors.New("403") }, Window{From: time.Hour, To: 2 * time.Hour, Location: time.UTC}, 6)
	b.now = func() time.Time { return time.Date(2026, 12, 6, 0, 30, 0, 0, time.UTC) }
	if wait, _ := b.wait(Vision); wait == 0 {
		t.Fatal("the window should hold vision work")
	}
	if wait, _ := b.wait(Embedding); wait != 0 {
		t.Fatal("the window should hold only vision work")
	}
	if err := b.Do(t.Context(), Embedding, radiancefake.EmbedModel, func(context.Context) error { return nil }); err != nil {
		t.Fatal(err)
	}
	// An unreadable fleet cuts the rate to a quarter: 6 a minute becomes one every 40 seconds.
	if wait, _ := b.wait(Embedding); wait != 40*time.Second {
		t.Fatalf("next request in %v", wait)
	}
}
