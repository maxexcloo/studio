package queue

import (
	"context"
	"log/slog"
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

// TextTurn waits while a text request for model would load it over image and video work:
// someone's own Radiance work runs or waits, or for a background request Dream's runs, and model
// isn't resident and doesn't fit beside it. It then names the model to ask: the one-card member
// while images run side by side, else a pool's member that fits in free memory, else model. A request a job's run waits on goes at once, as does any while
// Radiance's fleet can't be read. One a person waits on, such as Chat's or Enhance's, stops
// Dream's runs it would load over; a background one holds Dream's next run from when it starts
// waiting until done, so text gathers between Dream's runs rather than evicting one's model.
func (q *Queue) TextTurn(ctx context.Context, model string) (string, func(), error) {
	if ctx.Value(forWorkKey{}) != nil {
		return model, func() {}, nil
	}
	model = q.textMember(ctx, model)
	person := !radiance.InBackground(ctx)
	holding := false
	done := func() {
		if holding {
			q.mu.Lock()
			q.textHolds--
			q.mu.Unlock()
			q.releaseNext()
		}
	}
	for {
		q.ensureFleet(ctx)
		q.mu.Lock()
		known, warm := q.warm(model)
		fits := ""
		if known && !warm {
			fits = q.fitting(model)
		}
		inFlight := q.ownWorkInFlight()
		dream := q.dreamInFlight()
		if !person && !holding && known && !warm && fits == "" {
			holding = true
			q.textHolds++
		}
		wake := q.textWakeLocked()
		q.mu.Unlock()
		switch {
		case !known || warm:
			return model, done, nil
		case fits != "":
			return fits, done, nil
		case !inFlight && (person || !dream) && !q.ownWorkCame():
			if person {
				q.Attend()
				q.yieldDream()
			}
			return model, done, nil
		}
		timer := time.NewTimer(textPoll)
		select {
		case <-ctx.Done():
			timer.Stop()
			done()
			return model, func() {}, ctx.Err()
		case <-wake:
			timer.Stop()
		case <-timer.C:
		}
	}
}

// BetweenDream holds Dream's next run and waits out its current one, so Upkeep can go between them,
// until done. It doesn't hold, returning false, while anyone's own work runs or waits.
func (q *Queue) BetweenDream(ctx context.Context) (done func(), ok bool) {
	hold := func(by int) {
		q.mu.Lock()
		q.textHolds += by
		q.mu.Unlock()
	}
	release := func() { hold(-1); q.releaseNext() }
	for holding := false; ; {
		q.mu.Lock()
		free, dream, wake := !q.ownWorkInFlight(), q.dreamInFlight(), q.textWakeLocked()
		q.mu.Unlock()
		if ctx.Err() != nil || !free || q.ownWorkCame() {
			if holding {
				release()
			}
			return nil, false
		}
		// Dream's next run could start before the hold, so it is looked for again after.
		if !holding {
			holding = true
			hold(1)
			continue
		}
		if !dream {
			return release, true
		}
		timer := time.NewTimer(textPoll)
		select {
		case <-ctx.Done():
		case <-wake:
		case <-timer.C:
		}
		timer.Stop()
	}
}

// holdsDream reports whether Dream's next run waits for text, Upkeep or a gap; q.mu is held.
func (q *Queue) holdsDream() bool {
	return q.textHolds > 0 || q.gapHolds > 0 && !q.dreamInFlight()
}

// DreamGap waits for the gap between Dream's run under way and its next, and holds that until done, but not before
// the one under way ends. It returns false as soon as no gap is coming: with nothing of Dream's waiting behind the
// run the GPUs would stand idle, with two runs side by side the first to end would leave its GPU so, and someone's
// own work goes first.
func (q *Queue) DreamGap(ctx context.Context) (done func(), ok bool) {
	hold := func(by int) {
		q.mu.Lock()
		q.gapHolds += by
		q.mu.Unlock()
	}
	hold(1)
	release := func() { hold(-1); q.releaseNext() }
	for began := false; ; began = true {
		q.mu.Lock()
		runs := 0
		for _, r := range q.active {
			if r.dream && r.paced {
				runs++
			}
		}
		own, wake := q.ownWorkInFlight(), q.textWakeLocked()
		q.mu.Unlock()
		switch {
		case ctx.Err() != nil || own || runs > 1 || q.ownWorkCame() || !began && runs == 0 || !q.dreamWaitsDB():
			release()
			return nil, false
		case runs == 0:
			return release, true
		}
		timer := time.NewTimer(textPoll)
		select {
		case <-ctx.Done():
		case <-wake:
		case <-timer.C:
		}
		timer.Stop()
	}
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

// dreamWaitsDB reports whether Dream's own work waits unheld in the database. Callers must not hold q.mu. When the
// queue can't be read, none counts, so nothing holds the GPUs for it.
func (q *Queue) dreamWaitsDB() bool {
	waits, err := q.db.Jobs.DreamWaits(q.ctx, q.pausedModels())
	if err != nil && q.ctx.Err() == nil {
		slog.Error("read Dream's waiting work; no gap is counted on", "error", err)
	}
	return waits && err == nil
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
