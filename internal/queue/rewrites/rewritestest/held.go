// Package rewritestest holds a job's rewrite under way for tests of who is rewritten when.
package rewritestest

import (
	"context"
	"encoding/json"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// Held is a rewrite that holds each job until the test lets it go, noting the prompts
// under way and the most there were at once.
type Held struct {
	mu      sync.Mutex
	writing map[string]int
	most    int
	begun   chan string
	// Finish lets one rewrite go, or all once closed.
	Finish chan struct{}
}

func New() *Held {
	return &Held{writing: map[string]int{}, begun: make(chan string, 64), Finish: make(chan struct{})}
}

// Rewrite is the hook, which changes nothing.
func (h *Held) Rewrite(ctx context.Context, _ accounts.Account, job *jobs.Job, params map[string]json.RawMessage) error {
	key := job.Model + string(params["prompt"])
	h.mu.Lock()
	h.writing[key]++
	total := 0
	for _, n := range h.writing {
		total += n
	}
	h.most = max(h.most, total)
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		h.writing[key]--
		h.mu.Unlock()
	}()
	h.begun <- key
	select {
	case <-h.Finish:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// Most is the most rewrites there were at once.
func (h *Held) Most() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.most
}

// Began waits for the next rewrite to begin and names it, by its model and prompt.
func (h *Held) Began(t *testing.T) string {
	t.Helper()
	select {
	case key := <-h.begun:
		return key
	case <-time.After(10 * time.Second):
		t.Fatal("no rewrite began")
		return ""
	}
}

// Quiet fails the test if another rewrite begins.
func (h *Held) Quiet(t *testing.T) {
	t.Helper()
	select {
	case key := <-h.begun:
		t.Fatalf("the rewrite of %s began early", key)
	case <-time.After(50 * time.Millisecond):
	}
}
