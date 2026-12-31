package queue

import (
	"context"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/llm/asking"
)

// AskTurn looks once whether a text request for model may go (asking.Turns): not where it would load it over image
// and video work, as someone's own Radiance work runs or waits, or for a background request Dream's runs, and
// model isn't resident and doesn't fit beside it. It names the model to ask, a pool's member that fits in free
// memory or else model. While Radiance's fleet can't be read, any goes. One a person waits on stops Dream's runs it
// would load over; a background one that would load holds Dream's next run until EndHold. It looks and holds under
// one lock, so no run of Dream's starts between the two.
func (q *Queue) AskTurn(ctx context.Context, model string, person, holding bool) asking.Turn {
	q.ensureFleet(ctx)
	q.mu.Lock()
	known, warm := q.warm(model)
	fits := ""
	if known && !warm {
		fits = q.fitting(model)
	}
	inFlight := q.ownWorkInFlight()
	dream := q.dreamInFlight()
	turn := asking.Turn{Model: model, Wake: q.textWakeLocked()}
	if !person && !holding && known && !warm && fits == "" {
		turn.Held = true
		q.textHolds++
	}
	q.mu.Unlock()
	switch {
	case !known || warm:
		turn.Go = true
	case fits != "":
		turn.Go, turn.Model = true, fits
	case !inFlight && (person || !dream) && !q.ownWorkCame():
		turn.Go = true
		if person {
			q.Attend()
			q.yieldDream()
		}
	}
	return turn
}

// EndHold lets Dream's next run go once nothing else holds it (AskTurn, BetweenDream).
func (q *Queue) EndHold() {
	q.mu.Lock()
	q.textHolds--
	q.mu.Unlock()
	q.releaseNext()
}

// BetweenDream holds Dream's next run and waits out its current one, so Upkeep can go between them,
// until done. It doesn't hold, returning false, while anyone's own work runs or waits.
func (q *Queue) BetweenDream(ctx context.Context) (done func(), ok bool) {
	for holding := false; ; {
		q.mu.Lock()
		free, dream, wake := !q.ownWorkInFlight(), q.dreamInFlight(), q.textWakeLocked()
		q.mu.Unlock()
		if ctx.Err() != nil || !free || q.ownWorkCame() {
			if holding {
				q.EndHold()
			}
			return nil, false
		}
		// Dream's next run could start before the hold, so it is looked for again after.
		if !holding {
			holding = true
			q.mu.Lock()
			q.textHolds++
			q.mu.Unlock()
			continue
		}
		if !dream {
			return q.EndHold, true
		}
		timer := time.NewTimer(asking.TurnPoll)
		select {
		case <-ctx.Done():
		case <-wake:
		case <-timer.C:
		}
		timer.Stop()
	}
}

// holdsDream reports whether Dream's next run waits for text or Upkeep; q.mu is held.
func (q *Queue) holdsDream() bool {
	return q.textHolds > 0
}

// ownWorkCame reports whether anyone's own work waits in the database or, as it was read, went from there to run: a
// job counts as in flight before it stops waiting, so none is missed between the two. Callers must not hold q.mu.
func (q *Queue) ownWorkCame() bool {
	if q.ownWorkWaitsDB() {
		return true
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.ownWorkInFlight()
}

func (q *Queue) textWakeLocked() <-chan struct{} {
	if q.textWake == nil {
		q.textWake = make(chan struct{})
	}
	return q.textWake
}

func (q *Queue) wakeTextLocked() {
	if q.textWake != nil {
		close(q.textWake)
		q.textWake = make(chan struct{})
	}
}

// dreamInFlight reports whether a Dream request holds the GPUs; q.mu is held.
func (q *Queue) dreamInFlight() bool {
	for _, other := range q.active {
		if other.dream && other.paced {
			return true
		}
	}
	return false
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
