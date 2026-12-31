package upkeep

import (
	"cmp"
	"context"
	"fmt"
	"log/slog"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
)

// check asks the fleet whether work for model may go now, returning how long to wait if not and why,
// and whether that is because the model can't run at all.
func (b *Background) check(ctx context.Context, work Work, model string) (wait time.Duration, why string, stuck bool) {
	fleet, err := b.load(ctx)
	b.mu.Lock()
	switch {
	case err != nil && ctx.Err() == nil && !b.blind:
		slog.Warn("Studio can't read Radiance's fleet; background AI work waits for it", "error", err)
		b.blind = true
	case err == nil && b.blind:
		slog.Info("Studio reads Radiance's fleet again")
		b.blind = false
	}
	embedder := b.embedder
	b.mu.Unlock()
	switch {
	case ctx.Err() != nil:
		return b.poll, "", false
	case err != nil:
		return max(b.poll, b.spacing), "Radiance's fleet can't be read", true
	}
	var target *radiance.FleetModel
	for i := range fleet.Models {
		m := &fleet.Models[i]
		if !m.Adapter && (m.ID == model || slices.Contains(m.Aliases, model)) {
			target = m
			break
		}
	}
	if target == nil {
		return b.poll, model + " is not in Radiance's fleet", true
	}
	fits := work != Text && room(fleet, *target, work)
	if target.State != "resident" && !fits && !b.parks(ctx, *target, work) {
		return b.poll, target.ID + " is " + target.State, target.State == "failed"
	}
	if target.Waiting > 0 {
		return b.poll, fmt.Sprintf("%d requests wait for %s, %s", target.Waiting, target.ID, cmp.Or(target.WaitingFor, target.State)), false
	}
	if work == Vision && target.InFlight > 0 {
		return b.poll, target.ID + " is running", false
	}
	for _, m := range fleet.Models {
		if m.Adapter || m.ID == target.ID || m.TextServer != target.TextServer {
			continue
		}
		switch {
		case m.State == "loading" || m.State == "waiting" || m.Waiting > 0 && m.State != "failed":
			why := m.ID + " is " + m.State
			if m.WaitingFor != "" {
				why += " for " + m.WaitingFor
			}
			return b.poll, why, false
		case (work == Vision || target.State != "resident" && !fits) && m.InFlight > 0 && m.ID != embedder && !slices.Contains(m.Aliases, embedder):
			return b.poll, m.ID + " is running", false
		}
	}
	return 0, "", false
}

// parks reports whether work may load m though Radiance parks idle models for it: any task's during a
// turn, and vision work inside set hours, once check finds nothing running or waited for. Studio
// being idle isn't enough.
func (b *Background) parks(ctx context.Context, m radiance.FleetModel, work Work) bool {
	if work == Text || m.State != "cold" && m.State != "parked" {
		return false
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	hours := b.hoursOf(taskOf(ctx, work))
	return b.release != nil || work == Vision && (b.catching || hours.Location != nil && hours.From != hours.To && hours.Open(b.now()))
}

// embeddingRoom is the free memory a card needs before background work loads an embedding model beside one at
// work, or one whose charge Radiance doesn't know yet, as it learns a model's charge when it first loads.
const embeddingRoom = 5 << 29 // 2.5 GiB

// room reports whether loading m would evict nothing: m is cold or parked, no model waits, and a card has room for
// it. An embedding model, small and quick to load, may do so beside models at work, as the room Radiance states is
// what theirs leave: Dream keeps every GPU busy, so its ideas would seldom be compared by meaning otherwise. A vision
// model may not, nor beside a resident two-card model, nor before Radiance knows its charge. Radiance parks or evicts
// either as usual when it needs the room.
func room(f radiance.Fleet, m radiance.FleetModel, work Work) bool {
	if m.TextServer || work == Vision && m.Charge == 0 {
		return false
	}
	if m.State != "cold" && m.State != "parked" {
		return false
	}
	need := cmp.Or(m.Charge, embeddingRoom)
	for _, other := range f.Models {
		if other.Adapter || other.TextServer != m.TextServer {
			continue
		}
		if other.Waiting > 0 {
			return false
		}
		if other.InFlight > 0 || other.State == "resident" && other.TP >= 2 {
			if work != Embedding {
				return false
			}
			need = max(need, embeddingRoom)
		}
	}
	return slices.ContainsFunc(f.Cards, func(c radiance.FleetCard) bool { return c.FreeBytes >= need })
}
