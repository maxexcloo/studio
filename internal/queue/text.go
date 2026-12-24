package queue

import (
	"context"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
)

// textPoll is how often a text request waiting for people's work to end looks again.
var textPoll = 2 * time.Second

// forWorkKey marks a text request made for a job's own preparation, such as rewriting its prompt,
// which its run waits on.
type forWorkKey struct{}

func forWork(ctx context.Context) context.Context { return context.WithValue(ctx, forWorkKey{}, true) }

// TextTurn waits while a text request for model would load it over people's image and video
// work: someone's own Radiance work runs or waits, model isn't resident and doesn't fit beside it.
// It then names the model to ask: a pool's member that fits in free memory, else model. A request
// a job's run waits on goes at once, as does any while Radiance's fleet can't be read. One a
// person waits on, such as Chat's or Enhance's, stops Dream's runs it would load over.
func (q *Queue) TextTurn(ctx context.Context, model string) (string, error) {
	if ctx.Value(forWorkKey{}) != nil {
		return model, nil
	}
	waits := !radiance.InBackground(ctx)
	for {
		q.ensureFleet(ctx)
		q.mu.Lock()
		known, warm := q.warm(model)
		fits := ""
		if known && !warm {
			fits = q.fitting(model)
		}
		inFlight := q.ownWorkInFlight()
		q.mu.Unlock()
		switch {
		case !known || warm:
			return model, nil
		case fits != "":
			return fits, nil
		case !inFlight && !q.ownWorkWaitsDB():
			if waits {
				q.Attend()
				q.yieldDream()
			}
			return model, nil
		}
		select {
		case <-ctx.Done():
			return model, ctx.Err()
		case <-time.After(textPoll):
		}
	}
}

// fitting is model, or the first of a pool's members, that loads into free memory evicting
// nothing, empty for none; q.mu is held.
func (q *Queue) fitting(model string) string {
	ids := append([]string{model}, q.view.cards[model].Pool...)
	if i := slices.IndexFunc(ids, q.view.fleet.Fits); i >= 0 {
		return ids[i]
	}
	return ""
}
