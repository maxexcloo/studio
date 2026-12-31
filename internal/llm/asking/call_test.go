package asking

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// kept is what a store kept of each text model, read once the calls are over.
func kept(t *testing.T, db *store.Store) map[string]statistics.ModelPerformance {
	t.Helper()
	ctx, stop := context.WithCancel(t.Context())
	stop()
	db.Statistics.KeepSamples(ctx)
	rows, err := db.Statistics.Performance(t.Context(), 30)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]statistics.ModelPerformance{}
	for _, r := range rows {
		out[r.Model+" "+r.Kind] = r
	}
	return out
}

func callStore(t *testing.T) *store.Store {
	t.Helper()
	db, err := store.Open(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	return db
}

// A request that ran out of its own time isn't kept, but makes the next one a second try.
func TestARequestOutOfTimeCountsOnceFollowed(t *testing.T) {
	t.Parallel()
	db := callStore(t)
	ask := func(ctx context.Context, model string) {
		ctx, done := Asking(ctx, model)
		defer done()
		Record(ctx, db.Statistics, statistics.ModelSample{Model: model, Kind: Job(ctx), Succeeded: true})
	}
	late, cancel := context.WithDeadlineCause(t.Context(), time.Now().Add(-time.Second), errors.New("late"))
	defer cancel()
	ctx, done := WithCall(t.Context())
	slow := context.WithValue(late, callKey{}, callOf(ctx))
	ask(slow, "slow")
	ask(ctx, "second")
	done()
	ctx, done = WithCall(t.Context())
	ask(ctx, "alone")
	ask(context.WithValue(late, callKey{}, callOf(ctx)), "slow")
	done()
	got := kept(t, db)
	if _, ok := got["slow chat"]; ok || got["second chat"].RetryRate != 1 || got["alone chat"].RetryRate != 0 {
		t.Errorf("got %+v", got)
	}
}

// What a request is for follows whoever asked last, and a refusal.
func TestARequestSaysWhyItsModelWasChosen(t *testing.T) {
	t.Parallel()
	ctx, done := WithCall(t.Context())
	defer done()
	Asking(ctx, "typed")
	if got := callOf(ctx).now; got != statistics.ReasonNamed {
		t.Errorf("a named model was chosen for %s", got)
	}
	Asking(Because(ctx, "typed", statistics.ReasonIdle), "typed")
	if got := callOf(ctx).now; got != statistics.ReasonIdle {
		t.Errorf("a chore's model was chosen for %s", got)
	}
	NoteRefused(ctx, "typed-uncensored")
	if got := callOf(ctx).now; got != statistics.ReasonRefused {
		t.Errorf("a refusal's model was chosen for %s", got)
	}
}
