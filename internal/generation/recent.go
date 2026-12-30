package generation

import (
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/store/jobs"
)

// recentGenerates answers a generate call repeated within two minutes in the same run, as a client
// retrying a call it thinks failed does, with the jobs the first one queued; a chat's next turn
// asking for the same again queues it again.
var recentGenerates = recentCalls{calls: map[string]recentCall{}}

type recentCall struct {
	at      time.Time
	outcome Outcome
	jobs    []jobs.Job
}

type recentCalls struct {
	mu    sync.Mutex
	calls map[string]recentCall
}

func (r *recentCalls) get(key string) (recentCall, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for k, call := range r.calls {
		if time.Since(call.at) > 2*time.Minute {
			delete(r.calls, k)
		}
	}
	call, ok := r.calls[key]
	return call, ok
}

func (r *recentCalls) put(key string, call recentCall) {
	r.mu.Lock()
	defer r.mu.Unlock()
	call.at = time.Now()
	r.calls[key] = call
}
