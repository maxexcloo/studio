package queue

import (
	"context"
	"time"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// These open the queue to its tests outside the package, which run Radiance's own providers and so
// import what imports the queue.

const RefusalTries = refusalTries

// RefusalDelay is refusalDelay, for a test to shorten.
var RefusalDelay = &refusalDelay

func (q *Queue) Store() *store.Store { return q.db }

func (q *Queue) Files() *media.Files { return q.files }

func (q *Queue) EnsureFleet(ctx context.Context) { q.ensureFleet(ctx) }

func (q *Queue) SetProvider(route string, provider Provider) { q.providers[route] = provider }

func (q *Queue) SetStoragePoll(every time.Duration) { q.storagePoll = every }

func (q *Queue) SetSaveDelays(delays ...time.Duration) { q.saveDelays = delays }

// Streak is how many failures in a row model counts.
func (q *Queue) Streak(model string) int {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.streaks[model]
}

// RestMember has member found failed long enough ago to be tried again.
func (q *Queue) RestMember(member string) { q.failedAt[member] = time.Now().Add(-memberRest) }

// Member is the pool member job would run on.
func (q *Queue) Member(job jobs.Job) string {
	placed, _ := q.place(job)
	return placed.Member
}

// OwnModels are the defaults tried for a job that leaves the cloud.
func (q *Queue) OwnModels(ctx context.Context, a accounts.Account, job jobs.Job) ([]string, error) {
	return q.ownModels(ctx, a, job)
}
