package queue

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
)

const (
	// maxRefusals bounds the refusals kept, the oldest going first.
	maxRefusals = 1000
	// refusalStands is how long a refusal is remembered for a client that names no turn.
	refusalStands = 10 * time.Minute
)

// refusals are the turns the adults-only check refused, so what is left of each is refused too.
type refusals struct {
	mu sync.Mutex
	at map[refusal]time.Time
}

// refusal is a turn of a conversation, or the conversation alone where its client names no turn.
type refusal struct{ kind, ref, turn string }

func (r *refusals) add(from store.Origin, turn string) {
	if from.Ref == "" {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.at == nil {
		r.at = map[refusal]time.Time{}
	}
	r.at[refusal{from.Kind, from.Ref, turn}] = time.Now()
	if len(r.at) <= maxRefusals {
		return
	}
	var oldest refusal
	var first time.Time
	for key, at := range r.at {
		if first.IsZero() || at.Before(first) {
			oldest, first = key, at
		}
	}
	delete(r.at, oldest)
}

func (r *refusals) when(from store.Origin, turn string) (time.Time, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	at, ok := r.at[refusal{from.Kind, from.Ref, turn}]
	return at, ok
}

// Refused notes that the adults-only check refused something asked for under ctx, before it became
// a job, when err says so.
func (q *Queue) Refused(ctx context.Context, err error) {
	if errors.Is(err, safety.ErrRefused) {
		q.refusals.add(From(ctx), Run(ctx))
	}
}

// Forget drops what a deleted conversation was refused.
func (q *Queue) Forget(from store.Origin) {
	q.refusals.mu.Lock()
	defer q.refusals.mu.Unlock()
	for key := range q.refusals.at {
		if key.kind == from.Kind && key.ref == from.Ref {
			delete(q.refusals.at, key)
		}
	}
}
