package upkeep

import (
	"context"
	"log/slog"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
)

// Task is a part of Upkeep with hours of its own.
type Task string

const (
	Embeddings   Task = "embeddings"
	DreamReviews Task = "dream-reviews"
	Captions     Task = "captions"
)

// order is how tasks share a turn: embeddings take seconds, and a review of a Dream image writes
// its caption too, so captions come last and never describe one twice.
var order = []Task{Embeddings, DreamReviews, Captions}

// taskOf is the task a request belongs to, "" for one with no hours, as text has.
func taskOf(ctx context.Context, work Work) Task {
	if work == Embedding {
		return Embeddings
	}
	switch radiance.Job(ctx) {
	case "caption":
		return Captions
	case "quality":
		return DreamReviews
	}
	return ""
}

type waiter struct {
	task   Task
	vision bool
	// stuck is set while the model can't run at all, so nothing waits behind it.
	stuck bool
}

// Dream has the fleet for turnEvery after a turn that left nothing waiting, and for retryEvery after
// one Radiance kept from finishing.
const (
	turnEvery  = 15 * time.Minute
	retryEvery = 5 * time.Minute
)

// behind is how long w waits for a task before its own in order: one with a request waiting, or that
// just ended one and may ask for the next. Embeddings go first only during a turn or while one is
// asked for, as outside one they may wait for room a loaded vision model doesn't need.
func (b *Background) behind(w *waiter) (time.Duration, string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.gap != nil && b.gap.open {
		return b.poll, "Dream's ideas go first"
	}
	place := slices.Index(order, w.task)
	if place < 0 {
		return 0, ""
	}
	now := b.now()
	for other := range b.waiting {
		if i := slices.Index(order, other.task); i >= 0 && i < place && !other.stuck &&
			(other.task == Embeddings && (b.release != nil || b.asking) || other.vision && b.open(now, other.task)) {
			return b.poll, string(other.task) + " go first"
		}
	}
	if settled := b.last.Add(b.poll / 15); b.release != nil && now.Before(settled) && slices.Index(order, b.ranTask) < place {
		return settled.Sub(now), string(b.ranTask) + " go first"
	}
	return 0, ""
}

// takeTurn holds Dream for task's work inside its hours, reporting whether it now does. The turn
// serves every task whose hours are open and ends once nothing has used it for poll.
func (b *Background) takeTurn(ctx context.Context, task Task) bool {
	b.mu.Lock()
	if b.Between == nil || task == "" || b.asking || b.release != nil || !b.due(task) || b.now().Before(b.nextTurn) {
		b.mu.Unlock()
		return false
	}
	b.asking = true
	b.mu.Unlock()
	release, ok := b.Between(ctx)
	b.mu.Lock()
	b.asking = false
	if ok {
		b.release = release
		b.lapseLocked()
	} else {
		b.nextTurn = b.now().Add(b.poll)
	}
	b.mu.Unlock()
	if ok {
		slog.Info("Upkeep takes a turn before Dream", "task", task)
		b.Wake()
	}
	return ok
}

// lapseLocked starts the wait for the next use of a turn, or of catching up, afresh; b.mu is held.
func (b *Background) lapseLocked() {
	if b.lapse != nil {
		b.lapse.Stop()
	}
	b.lapse = time.AfterFunc(b.poll, b.endTurn)
}

// endTurn gives Dream the fleet back, unless a request is under way.
func (b *Background) endTurn() {
	b.mu.Lock()
	if len(b.running) > 0 || b.asking {
		b.lapseLocked()
		b.mu.Unlock()
		return
	}
	left := false
	for w := range b.waiting {
		left = left || w.task != "" && b.due(w.task)
	}
	if !left {
		b.catching = false
	}
	release := b.release
	if b.release = nil; release != nil {
		b.nextTurn = b.now().Add(turnEvery)
		if left {
			b.nextTurn = b.now().Add(retryEvery)
		}
	}
	b.mu.Unlock()
	if release != nil {
		slog.Info("Upkeep's turn ends", "left", left)
		release()
	}
}

// CatchUp opens every task's hours now, until nothing waits.
func (b *Background) CatchUp() {
	b.mu.Lock()
	b.catching, b.nextTurn = true, time.Time{}
	b.lapseLocked()
	b.mu.Unlock()
	b.Wake()
}

// SetHours gives task a window of its own.
func (b *Background) SetHours(task Task, window Window) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.hours == nil {
		b.hours = map[Task]Window{}
	}
	b.hours[task] = window
}

// hoursOf is the window task keeps; b.mu is held.
func (b *Background) hoursOf(task Task) Window {
	if window, ok := b.hours[task]; ok {
		return window
	}
	return b.window
}

// due reports whether task's hours are open now, when its work goes before Dream's; b.mu is held.
func (b *Background) due(task Task) bool {
	return b.catching || b.hoursOf(task).Open(b.now())
}

// Due reports whether task's hours are open now, when its work goes before Dream's.
func (b *Background) Due(task Task) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.due(task)
}

// TaskState is what a task is doing now.
type TaskState struct {
	// Running is whether Radiance has one of its requests, Asking whether its turn waits out Dream's
	// run, and Stuck whether its model can't run at all.
	Running, Asking, Stuck bool
	// Next is when its hours next open, zero while they are open.
	Next time.Time
}

// State is what task is doing now on model. A cloud model needs no hours for embeddings.
func (b *Background) State(task Task, model string) TaskState {
	if b.cloud != nil && modelnames.IsCloud(model) {
		state := b.cloud.State(task, "")
		if task != Embeddings {
			state.Next = b.State(task, "").Next
		}
		return state
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	state := TaskState{Running: b.running[task]}
	if !b.due(task) {
		state.Next = b.hoursOf(task).Next(b.now())
	}
	for w := range b.waiting {
		if w.task == task {
			state.Asking, state.Stuck = b.asking && b.due(task), w.stuck
		}
	}
	return state
}
