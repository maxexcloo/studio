package radiance

import (
	"context"
	"errors"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

// gapped is a pacer whose embedding model has no room but by an idle model's, beside a run of Dream's that ends in a
// minute, and how many times the gap after it was let go.
func gapped() (b *Background, let func() int) {
	b = NewBackground(func(context.Context) (Fleet, error) {
		return Fleet{Models: []FleetModel{{ID: "embed", State: "cold"}, {ID: "clip", State: "resident", TP: 2}}, Cards: []FleetCard{{}, {}}}, nil
	}, Window{From: time.Hour, To: 2 * time.Hour, Location: time.UTC}, 60)
	// Noon, outside Upkeep's hours.
	midnight := time.Now().UTC().Truncate(24 * time.Hour)
	b.now = func() time.Time { return midnight.Add(12*time.Hour + time.Since(midnight)) }
	var mu sync.Mutex
	times := 0
	b.Gap = func(ctx context.Context) (func(), bool) {
		select {
		case <-time.After(time.Minute):
		case <-ctx.Done():
			return nil, false
		}
		return func() {
			mu.Lock()
			times++
			mu.Unlock()
		}, true
	}
	return b, func() int {
		mu.Lock()
		defer mu.Unlock()
		return times
	}
}

// embedFor is work that embeds with a model that takes took to load and answer.
func embedFor(b *Background, took time.Duration) func(context.Context) error {
	return func(ctx context.Context) error {
		return b.Do(ctx, Embedding, "embed", func(context.Context) error {
			time.Sleep(took)
			return nil
		})
	}
}

// Work in the gap waits out Dream's run, loads the embedding model over the idle one whatever Upkeep's hours, and
// lets Dream go as it ends, time after time.
func TestWorkInTheGapLetsDreamGoAsItEnds(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		b, let := gapped()
		for i := range 2 {
			start := time.Now()
			if err := b.InGap(t.Context(), embedFor(b, 4*time.Second)); err != nil || time.Since(start) != 64*time.Second || let() != i+1 {
				t.Fatalf("gap %d: %v after %v, let go %d times", i, err, time.Since(start), let())
			}
		}
		failure := errors.New("the work's own")
		if err := b.InGap(t.Context(), func(context.Context) error { return failure }); !errors.Is(err, failure) || let() != 3 {
			t.Errorf("failed with %v, let go %d times", err, let())
		}
	})
}

// Two accounts' ideas share a gap, which stays until the last is done, and one that gives up waiting takes it from
// nobody.
func TestAGapStaysUntilTheLastInItIsDone(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		b, let := gapped()
		start := time.Now()
		var all sync.WaitGroup
		all.Go(func() {
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			if err := b.InGap(ctx, embedFor(b, 0)); !errors.Is(err, context.DeadlineExceeded) {
				t.Errorf("the one that gives up: %v", err)
			}
		})
		synctest.Wait()
		for _, took := range []time.Duration{3 * time.Second, 8 * time.Second} {
			all.Go(func() {
				if err := b.InGap(t.Context(), embedFor(b, took)); err != nil {
					t.Errorf("work of %v: %v", took, err)
				}
				if ended := time.Since(start); took == 3*time.Second && let() != 0 || ended != time.Minute+took {
					t.Errorf("work of %v ended after %v, with Dream let go %d times", took, ended, let())
				}
			})
		}
		all.Wait()
		if let() != 1 {
			t.Errorf("Dream was let go %d times", let())
		}
	})
}

// Embeddings that wait for Upkeep neither go in the gap nor hold it, however many there are.
func TestOnlyTheGapsOwnWorkGoesInIt(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		b, let := gapped()
		ctx, cancel := context.WithCancel(t.Context())
		var waiting sync.WaitGroup
		for range 40 {
			waiting.Go(func() {
				if err := b.Do(ctx, Embedding, "embed", func(context.Context) error {
					t.Error("Upkeep's embedding went over an idle model")
					return nil
				}); !errors.Is(err, context.Canceled) {
					t.Errorf("Upkeep's embedding: %v", err)
				}
			})
		}
		synctest.Wait()
		start := time.Now()
		if err := b.InGap(t.Context(), embedFor(b, 4*time.Second)); err != nil || time.Since(start) != 64*time.Second || let() != 1 {
			t.Errorf("%v after %v, let go %d times", err, time.Since(start), let())
		}
		time.Sleep(5 * time.Minute)
		cancel()
		waiting.Wait()
	})
}

func TestAGapClosesInTimeWhateverIsInIt(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		b, let := gapped()
		start := time.Now()
		err := b.InGap(t.Context(), func(ctx context.Context) error {
			<-ctx.Done()
			if took := time.Since(start); took != time.Minute+gapLimit {
				t.Errorf("its time ran out after %v", took)
			}
			time.Sleep(time.Second)
			if let() != 1 {
				t.Error("work that overruns still holds Dream")
			}
			late, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Minute)
			defer cancel()
			return embedFor(b, 0)(late)
		})
		if !errors.Is(err, context.DeadlineExceeded) || let() != 1 {
			t.Errorf("embedding once it closed: %v, let go %d times", err, let())
		}
	})
}

func TestWorkWithoutAGapIsToldSo(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		never := func(context.Context) error { t.Error("went without a gap"); return nil }
		if err := (*Background)(nil).InGap(t.Context(), never); !errors.Is(err, ErrNoGap) {
			t.Errorf("without a pacer: %v", err)
		}
		b, _ := gapped()
		b.Gap = func(context.Context) (func(), bool) { return nil, false }
		start := time.Now()
		for range 2 {
			if err := b.InGap(t.Context(), never); !errors.Is(err, ErrNoGap) || time.Since(start) != 0 {
				t.Errorf("none is coming: %v after %v", err, time.Since(start))
			}
		}
	})
}
