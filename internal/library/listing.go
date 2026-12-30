package library

import (
	"context"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
)

// listingKept is how long the LoRA list goes by one reading of the disks, which takes studio-agent a
// look at every file. Studio's own changes, a plugin's included, end it at once; the time bounds files
// changed elsewhere.
const listingKept = 5 * time.Second

type keptListing struct {
	mu      sync.Mutex
	listing agent.Listing
	until   time.Time
	// changes is how many changes Studio had made when the listing was asked for, so one read
	// before a change isn't used after it.
	changes int64
}

// installedFiles is studio-agent's listing as it was at most listingKept ago. Nothing may change it,
// and its downloads may have moved on.
func (l library) installedFiles(ctx context.Context) (agent.Listing, error) {
	if l.installed == nil {
		return l.Agent.List(ctx)
	}
	changes := l.Agent.Changes()
	l.installed.mu.Lock()
	kept, fresh := l.installed.listing, l.installed.changes == changes && time.Now().Before(l.installed.until)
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
	// One asked for before a change never replaces one asked for after it.
	if changes >= l.installed.changes {
		l.installed.listing, l.installed.until, l.installed.changes = listing, time.Now().Add(listingKept), changes
	}
	return listing, nil
}
