package radiance

import (
	"cmp"
	"context"
	"errors"
	"log/slog"
	"time"
)

// ErrNoGap is work for the gap between two of Dream's runs that has none coming, or lost it to someone's own work.
var ErrNoGap = errors.New("no gap between Dream's runs is coming")

// InGap runs work once Dream's run under way ends, before its next, which then starts as soon as work is done. The
// hours Upkeep keeps don't matter to it, as it is part of what Dream makes next, and neither does when Upkeep last
// had a turn. Requests work makes with Do go at once.
//
// It fails with ErrNoGap at once where no gap is coming (GapComing), as with nothing of Dream's waiting behind its
// run the cards would stand idle, and as soon as someone's own work wants them. Otherwise it waits as long as ctx
// allows, which may be a whole clip, so nothing a person waits for may be behind it.
func (b *Background) InGap(ctx context.Context, work func(context.Context) error) error {
	if b == nil || b.Between == nil || b.GapComing == nil || !b.GapComing(ctx) {
		return ErrNoGap
	}
	for {
		wake := b.wakeChan()
		b.mu.Lock()
		turn, asking := b.release != nil, b.asking
		if !turn && !asking {
			b.asking = true
		}
		b.mu.Unlock()
		if turn {
			// Upkeep holds Dream already, and gives it back once nothing has used its turn for a while.
			return work(ctx)
		}
		if !asking {
			break
		}
		timer := time.NewTimer(b.look())
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-wake:
		case <-timer.C:
		}
		timer.Stop()
	}
	release, ok := b.Between(ctx)
	b.mu.Lock()
	b.asking = false
	if ok {
		b.release = release
	}
	b.mu.Unlock()
	b.Wake()
	if !ok {
		return cmp.Or(ctx.Err(), ErrNoGap)
	}
	slog.Info("Dream's next ideas are compared between its runs")
	defer b.closeGap()
	return work(ctx)
}

// closeGap gives Dream the fleet back at once, unless one of Upkeep's requests took the gap too: the turn is then
// Upkeep's, and ends as its turns do.
func (b *Background) closeGap() {
	b.mu.Lock()
	if len(b.running) > 0 {
		b.lapseLocked()
		b.mu.Unlock()
		return
	}
	release := b.release
	b.release = nil
	if b.lapse != nil {
		b.lapse.Stop()
	}
	b.mu.Unlock()
	if release != nil {
		release()
	}
}
