package legacy

import (
	"context"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/store"
)

// Syncer keeps a running Studio current with a live legacy data directory, one sync at a time.
type Syncer struct {
	source, dataDir string
	interval        time.Duration
	db              *store.Store
	files           *media.Files
	hub             *events.Hub
	trigger         chan struct{}
	// fingerprint and failed are touched only by the running sync.
	fingerprint string
	failed      map[string]string
	mu          sync.Mutex
	status      SyncStatus
}

type SyncStatus struct {
	Running   bool        `json:"running"`
	StartedAt int64       `json:"startedAt,omitempty"`
	Last      *SyncResult `json:"last,omitempty"`
}

type SyncResult struct {
	StartedAt  int64  `json:"startedAt"`
	FinishedAt int64  `json:"finishedAt"`
	Outcome    string `json:"outcome"`
	Error      string `json:"error,omitempty"`
	Stats      Stats  `json:"stats"`
}

func NewSyncer(source, dataDir string, interval time.Duration, db *store.Store, files *media.Files, hub *events.Hub) *Syncer {
	return &Syncer{source: source, dataDir: dataDir, interval: interval, db: db, files: files, hub: hub, trigger: make(chan struct{}, 1), failed: map[string]string{}}
}

func (s *Syncer) Status() SyncStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.status
}

// Start asks Run for a sync now and reports false while one is already running or due.
func (s *Syncer) Start() bool {
	if !s.begin() {
		return false
	}
	s.trigger <- struct{}{}
	return true
}

// Run syncs at once and then each interval after the last sync finishes.
func (s *Syncer) Run(ctx context.Context) {
	// Snapshots left by a crash; each pass removes its own.
	if err := os.RemoveAll(filepath.Join(s.dataDir, snapshots)); err != nil {
		slog.Warn("Remove legacy snapshots", "error", err)
	}
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
			if !s.begin() {
				continue
			}
		case <-s.trigger:
		}
		s.run(ctx)
		timer.Reset(s.interval)
	}
}

func (s *Syncer) begin() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.status.Running {
		return false
	}
	s.status.Running, s.status.StartedAt = true, time.Now().UnixMilli()
	return true
}

func (s *Syncer) run(ctx context.Context) {
	status := s.Status()
	result := SyncResult{StartedAt: status.StartedAt, Outcome: "succeeded"}
	stats, ran, err := s.sync(ctx)
	result.FinishedAt, result.Stats = time.Now().UnixMilli(), stats
	switch {
	case err != nil:
		result.Outcome, result.Error = "failed", err.Error()
		if ctx.Err() != nil {
			// Committed rows keep their hashes, so the next pass resumes after them.
			slog.Info("Stop syncing legacy Studio", "media", stats.Media)
		} else {
			slog.Error("Sync legacy Studio", "error", err)
		}
	case !ran:
		// The stats of the last pass still describe what Studio holds.
		result.Outcome = "unchanged"
		if status.Last != nil {
			result.Stats = status.Last.Stats
		}
	default:
		slog.Info("Synced legacy Studio", "media", stats.Media, "removed", stats.Removed, "mismatches", stats.MismatchCount())
		for _, reason := range slices.Sorted(maps.Keys(stats.Mismatches)) {
			slog.Warn("Legacy mismatch", "reason", reason, "count", stats.Mismatches[reason], "keys", stats.MismatchKeys[reason])
		}
		s.hub.Publish(0, "legacy.imported", nil)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.status = SyncStatus{Last: &result}
}

// sync runs a pass unless the legacy database is as the last successful pass found it.
// Library files and media are read only in a pass, so they wait for the database to change.
func (s *Syncer) sync(ctx context.Context) (Stats, bool, error) {
	if err := differentTarget(s.source, s.dataDir); err != nil {
		return Stats{}, false, err
	}
	start := time.Now()
	fingerprint, err := fingerprint(s.source)
	if err != nil {
		return Stats{}, false, err
	}
	if fingerprint == s.fingerprint {
		slog.Info("Legacy Studio is unchanged", "checked", time.Since(start))
		return Stats{}, false, nil
	}
	slog.Info("Sync legacy Studio", "progress", "Legacy Studio changed", "checked", time.Since(start))
	scratch, err := snapshotDir(s.dataDir)
	if err != nil {
		return Stats{}, false, err
	}
	stats, err := run(ctx, options{from: s.source, scratch: scratch, db: s.db, files: s.files, progress: progressLog{}, failed: s.failed})
	if err == nil {
		s.fingerprint = fingerprint
	}
	return stats, true, err
}

type progressLog struct{}

func (progressLog) Write(p []byte) (int, error) {
	slog.Info("Sync legacy Studio", "progress", strings.TrimSpace(string(p)))
	return len(p), nil
}
