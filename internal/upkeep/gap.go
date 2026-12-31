package upkeep

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
)

// ErrNoGap is work for the gap between two of Dream's runs that has none coming, or lost it to someone's own work.
var ErrNoGap = errors.New("no gap between Dream's runs is coming")

// gapLimit is the longest a gap stays open, however long those inside take: the embedding model loads in about four
// seconds and answers in one, and Dream's next run waits meanwhile. Nobody joins one after gapJoins, as too little
// is left of it.
const (
	gapLimit = 30 * time.Second
	gapJoins = 15 * time.Second
)

// gap is one gap between two of Dream's runs, shared by all whose work waits for it. b.mu guards it.
type gap struct {
	// settled closes once it is open or lost, open is whether it is still held, and ends when it is let go at latest.
	settled chan struct{}
	open    bool
	ends    time.Time
	// inside counts the callers waiting for it or at work in it, the last of whom lets it go, or by cancel gives up on
	// it.
	inside  int
	cancel  context.CancelFunc
	release func()
}

type gapKey struct{}

// gapOf is the gap ctx's work is in, or nil.
func gapOf(ctx context.Context) *gap {
	g, _ := ctx.Value(gapKey{}).(*gap)
	return g
}

// InGap runs work once Dream's run under way ends, before its next, which goes as soon as all in the gap are done and
// gapLimit after it opened at the latest, when work's ctx ends too. Whatever hours Upkeep keeps, requests work makes
// with Do and that ctx go at once, over models only kept open, and nobody else's go before the gap closes.
//
// It fails with ErrNoGap as soon as no gap is coming (Gap). Otherwise it waits as long as ctx allows, which may be a
// whole clip, so nothing a person waits for may be behind it.
func (b *Background) InGap(ctx context.Context, work func(context.Context) error) error {
	if b == nil || b.Gap == nil {
		return ErrNoGap
	}
	b.mu.Lock()
	g := b.gap
	if g != nil && g.open && time.Until(g.ends) < gapLimit-gapJoins {
		b.mu.Unlock()
		return ErrNoGap
	}
	if g == nil {
		// It is for all who join it, so the first's leaving ends it for nobody else.
		waiting, cancel := context.WithCancel(context.WithoutCancel(ctx))
		g = &gap{settled: make(chan struct{}), cancel: cancel}
		b.gap = g
		go b.awaitGap(waiting, g)
	}
	g.inside++
	b.mu.Unlock()
	defer b.leaveGap(g)
	select {
	case <-g.settled:
	case <-ctx.Done():
		return ctx.Err()
	}
	b.mu.Lock()
	open, ends := g.open, g.ends
	b.mu.Unlock()
	if !open {
		return ErrNoGap
	}
	inside, cancel := context.WithDeadline(context.WithValue(ctx, gapKey{}, g), ends)
	defer cancel()
	return work(inside)
}

// awaitGap opens g once Dream's run ends, or settles that it won't.
func (b *Background) awaitGap(ctx context.Context, g *gap) {
	release, ok := b.Gap(ctx)
	b.mu.Lock()
	if ok {
		g.open, g.release, g.ends = true, release, time.Now().Add(gapLimit)
		time.AfterFunc(gapLimit, func() { b.closeGap(g) })
	} else if b.gap == g {
		b.gap = nil
	}
	left := g.inside == 0
	b.mu.Unlock()
	close(g.settled)
	if ok && left {
		b.closeGap(g)
	}
}

// leaveGap counts a caller out of g, and lets it go behind the last.
func (b *Background) leaveGap(g *gap) {
	b.mu.Lock()
	g.inside--
	last := g.inside == 0
	if last && b.gap == g {
		// Whoever comes now waits for another.
		b.gap = nil
	}
	b.mu.Unlock()
	if last {
		g.cancel()
		b.closeGap(g)
	}
}

// closeGap lets Dream's next run go, once, and whoever waited for the gap to close look again.
func (b *Background) closeGap(g *gap) {
	b.mu.Lock()
	was := g.open
	g.open = false
	if b.gap == g {
		b.gap = nil
	}
	b.mu.Unlock()
	if was {
		slog.Info("The gap between Dream's runs closes")
		g.release()
		b.Wake()
	}
}

// doInGap is Do for work in a gap, which waits for nothing of Upkeep's: only for the fleet, as long as ctx lasts. It
// is ErrNoGap once its model would load beside another at work, by a reading made afresh, as someone's own job may
// start in the gap.
func (b *Background) doInGap(ctx context.Context, work Work, model string, call func(context.Context) error) error {
	for b.load != nil {
		if b.Refresh != nil {
			b.Refresh()
		}
		if b.occupied(ctx, model) {
			return ErrNoGap
		}
		wait, why, _ := b.check(ctx, work, model)
		if wait == 0 {
			break
		}
		if why != "" {
			slog.Debug("Work in Dream's gap waits", "model", model, "reason", why)
		}
		timer := time.NewTimer(min(wait, b.poll/15))
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
	if work == Embedding {
		b.mu.Lock()
		b.embedder = model
		b.mu.Unlock()
	}
	return call(radiance.WithBackground(ctx))
}

// occupied reports whether model would have to load beside another at work on its server, or whether that can't be
// read. As in check, a request that waits for a model that failed is no work, and one already open loads nothing.
func (b *Background) occupied(ctx context.Context, model string) bool {
	fleet, err := b.load(ctx)
	i := slices.IndexFunc(fleet.Models, func(m radiance.FleetModel) bool {
		return !m.Adapter && (m.ID == model || slices.Contains(m.Aliases, model))
	})
	if err != nil || i < 0 {
		return true
	}
	target := fleet.Models[i]
	return target.State != "resident" && slices.ContainsFunc(fleet.Models, func(m radiance.FleetModel) bool {
		return !m.Adapter && m.TextServer == target.TextServer && m.ID != target.ID && (m.InFlight > 0 || m.Waiting > 0 && m.State != "failed")
	})
}
