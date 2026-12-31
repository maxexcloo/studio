package radiance

import (
	"context"
	"errors"
	"testing"
	"testing/synctest"
	"time"
)

// gapped is a pacer beside Dream's run, which ends in a minute, and how many times it was held and let go.
func gapped(coming, own bool) (b *Background, held, let *int) {
	b = NewBackground(func(context.Context) (Fleet, error) {
		return Fleet{Models: []FleetModel{{ID: "embed", State: "cold"}, {ID: "clip", State: "resident", TP: 2}}, Cards: []FleetCard{{}, {}}}, nil
	}, Window{From: time.Hour, To: 2 * time.Hour, Location: time.UTC}, 60)
	held, let = new(int), new(int)
	b.GapComing = func(context.Context) bool { return coming }
	b.Between = func(ctx context.Context) (func(), bool) {
		if own {
			return nil, false
		}
		select {
		case <-time.After(time.Minute):
		case <-ctx.Done():
			return nil, false
		}
		*held++
		return func() { *let++ }, true
	}
	return b, held, let
}

// Work for the gap waits out Dream's run, may load the embedding model over the idle one whatever Upkeep's hours,
// and gives the cards back as it ends. A gap soon after isn't held back, as Upkeep's own next turn would be.
func TestWorkInTheGapGivesTheCardsBackAtOnce(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		b, held, let := gapped(true, false)
		// Noon, outside Upkeep's hours.
		midnight := time.Now().UTC().Truncate(24 * time.Hour)
		b.now = func() time.Time { return midnight.Add(12*time.Hour + time.Since(midnight)) }
		failure := errors.New("the work's own")
		for i := range 2 {
			start, embedded := time.Now(), time.Duration(0)
			err := b.InGap(t.Context(), func(ctx context.Context) error {
				if err := b.Do(ctx, Embedding, "embed", func(context.Context) error {
					embedded = time.Since(start)
					time.Sleep(4 * time.Second)
					return nil
				}); err != nil {
					return err
				}
				return failure
			})
			if !errors.Is(err, failure) || embedded != time.Minute || time.Since(start) != 64*time.Second || *held != i+1 || *let != i+1 {
				t.Fatalf("gap %d: %v, embedded %v in, back after %v, held %d and let go %d", i, err, embedded, time.Since(start), *held, *let)
			}
		}
	})
}

func TestWorkWithoutAGapIsToldSo(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		never := func(context.Context) error { t.Error("went without a gap"); return nil }
		for name, c := range map[string]struct{ coming, own bool }{"none is coming": {false, false}, "someone's own work comes": {true, true}} {
			b, _, _ := gapped(c.coming, c.own)
			start := time.Now()
			if err := b.InGap(t.Context(), never); !errors.Is(err, ErrNoGap) || time.Since(start) != 0 {
				t.Errorf("%s: %v after %v", name, err, time.Since(start))
			}
		}
		if err := (*Background)(nil).InGap(t.Context(), never); !errors.Is(err, ErrNoGap) {
			t.Errorf("without a pacer: %v", err)
		}
		b, held, _ := gapped(true, false)
		ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
		defer cancel()
		if err := b.InGap(ctx, never); !errors.Is(err, context.DeadlineExceeded) || *held != 0 {
			t.Errorf("out of time: %v", err)
		}
	})
}
