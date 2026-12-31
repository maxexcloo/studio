package queue

import (
	"context"
	"database/sql"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

type admittingKey struct{}

// lockWatching notes whether an admission reads Radiance's fleet while it holds the queue.
type lockWatching struct {
	residentHeld
	q    *Queue
	held atomic.Bool
}

func (l *lockWatching) Fleet(ctx context.Context) (radiance.Fleet, map[string]radiance.Model, error) {
	if ctx.Value(admittingKey{}) != nil {
		if l.q.creating.TryLock() {
			l.q.creating.Unlock()
		} else {
			l.held.Store(true)
		}
	}
	return l.residentHeld.Fleet(ctx)
}

// Radiance may take seconds to answer for its fleet, so an admission asks before it holds up every
// other, and cancelling, moving and pausing, though a model starts or finishes meanwhile.
func TestAdmissionReadsTheFleetBeforeItHoldsTheQueue(t *testing.T) {
	f := newAffinityFixture(t)
	watching := &lockWatching{residentHeld: f.provider, q: f.q}
	f.q.providers["image"], f.q.providers["video"] = watching, watching
	batch := []jobs.Job{{Kind: "image", Model: "warm", Request: []byte(`{"prompt":"a gum tree"}`)}}
	if err := f.q.AdmitRecorded(context.WithValue(t.Context(), admittingKey{}, true), f.account, batch, func(context.Context, *sql.Tx, []jobs.Job) error {
		f.q.mu.Lock()
		defer f.q.mu.Unlock()
		f.q.fleetDirty = true
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if f.next() != batch[0].ID {
		t.Error("the job should start")
	}
	if watching.held.Load() {
		t.Error("the fleet was read while the queue was held")
	}
}
