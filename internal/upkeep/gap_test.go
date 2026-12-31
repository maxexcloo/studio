package upkeep

import (
	"context"
	"errors"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
)

// gapped is a pacer whose embedding model has no room but by an idle model's, beside a run of Dream's that ends in a
// minute, and how many times the gap after it was let go.
func gapped() (b *Background, let func() int) {
	b = New(func(context.Context) (radiance.Fleet, error) {
		return radiance.Fleet{Models: []radiance.FleetModel{{ID: "embed", State: "cold"}, {ID: "clip", State: "resident", TP: 2}}, Cards: []radiance.FleetCard{{}, {}}}, nil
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

// Someone's own clip that starts once the gap is open, unseen by a reading a moment old, keeps the embedding model
// from loading, and the work is told so at once.
func TestNothingLoadsBesideAClipThatStartsInTheGap(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		b, let := gapped()
		var mu sync.Mutex
		running, seen := 0, 0
		b.Refresh = func() {
			mu.Lock()
			defer mu.Unlock()
			seen = running
		}
		b.load = func(context.Context) (radiance.Fleet, error) {
			mu.Lock()
			defer mu.Unlock()
			return radiance.Fleet{Models: []radiance.FleetModel{{ID: "embed", State: "cold"}, {ID: "clip", State: "resident", TP: 2, InFlight: seen}}, Cards: []radiance.FleetCard{{}, {}}}, nil
		}
		err := b.InGap(t.Context(), func(ctx context.Context) error {
			mu.Lock()
			running = 1
			mu.Unlock()
			return b.Do(ctx, Embedding, "embed", func(context.Context) error {
				t.Error("the embedding model loaded beside a clip")
				return nil
			})
		})
		if !errors.Is(err, ErrNoGap) || let() != 1 {
			t.Errorf("%v, with Dream let go %d times", err, let())
		}
	})
}

// Only a model at work on the same server ends the gap, and only for one that would have to load beside it.
func TestAGapGoesOnWhereNothingLoadsBesideWork(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		state string
		other radiance.FleetModel
		goes  bool
	}{
		"beside a clip":                       {"cold", radiance.FleetModel{State: "resident", InFlight: 1}, false},
		"beside a clip that waits":            {"cold", radiance.FleetModel{State: "cold", Waiting: 1}, false},
		"one that failed, still waited for":   {"cold", radiance.FleetModel{State: "failed", Waiting: 1}, true},
		"already open":                        {"resident", radiance.FleetModel{State: "resident", InFlight: 1}, true},
		"beside a text server's model":        {"cold", radiance.FleetModel{State: "resident", InFlight: 1, TextServer: true}, true},
		"beside an adapter of a running clip": {"cold", radiance.FleetModel{State: "resident", InFlight: 1, Adapter: true}, true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			synctest.Test(t, func(t *testing.T) {
				b, let := gapped()
				c.other.ID = "other"
				b.load = func(context.Context) (radiance.Fleet, error) {
					return radiance.Fleet{Models: []radiance.FleetModel{{ID: "embed", State: c.state}, c.other}, Cards: []radiance.FleetCard{{}, {}}}, nil
				}
				start, want := time.Now(), 61*time.Second
				err := b.InGap(t.Context(), embedFor(b, time.Second))
				if !c.goes {
					want = time.Minute
				}
				if c.goes != (err == nil) || !c.goes && !errors.Is(err, ErrNoGap) || time.Since(start) != want || let() != 1 {
					t.Errorf("%v after %v, with Dream let go %d times", err, time.Since(start), let())
				}
			})
		})
	}
}

func TestNobodyJoinsAGapNearItsEnd(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		b, let := gapped()
		if err := b.InGap(t.Context(), func(context.Context) error {
			time.Sleep(gapJoins)
			if err := b.InGap(t.Context(), embedFor(b, time.Second)); err != nil {
				t.Errorf("joining in time: %v", err)
			}
			if err := b.InGap(t.Context(), embedFor(b, 0)); !errors.Is(err, ErrNoGap) {
				t.Errorf("joining too late: %v", err)
			}
			return nil
		}); err != nil || let() != 1 {
			t.Errorf("%v, with Dream let go %d times", err, let())
		}
	})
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
