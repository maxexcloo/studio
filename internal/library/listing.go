package library

import (
	"context"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
)

// listingKept is how long the LoRA list goes by one reading of the disks, which takes studio-agent a
// look at every file. Studio's own changes end it at once; the time bounds files changed elsewhere.
const listingKept = 5 * time.Second

type keptListing struct {
	mu      sync.Mutex
	listing agent.Listing
	until   time.Time
	// changes counts what ended a listing, so one read before a change isn't kept after it.
	changes int
}

// installedFiles is studio-agent's listing as it was at most listingKept ago. Nothing may change it,
// and its downloads may have moved on.
func (l library) installedFiles(ctx context.Context) (agent.Listing, error) {
	if l.installed == nil {
		return l.Agent.List(ctx)
	}
	l.installed.mu.Lock()
	kept, fresh, changes := l.installed.listing, time.Now().Before(l.installed.until), l.installed.changes
	l.installed.mu.Unlock()
	if fresh {
		return kept, nil
	}
	listing, err := l.Agent.List(ctx)
	if err != nil {
		return listing, err
	}
	l.installed.mu.Lock()
	defer l.installed.mu.Unlock()
	if l.installed.changes == changes {
		l.installed.listing, l.installed.until = listing, time.Now().Add(listingKept)
	}
	return listing, nil
}

// filesChanged has the next LoRA list read the disks again.
func (l library) filesChanged() {
	if l.installed == nil {
		return
	}
	l.installed.mu.Lock()
	l.installed.changes++
	l.installed.until = time.Time{}
	l.installed.mu.Unlock()
}
