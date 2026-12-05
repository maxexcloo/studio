package legacy

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/store"
)

var ErrBusy = errors.New("a legacy sync is already running")

// Syncer keeps a running Studio current with a live legacy data directory, one sync at a time.
type Syncer struct {
	source, dataDir string
	interval        time.Duration
	db              *store.Store
	files           *media.Files
	hub             *events.Hub
	trigger         chan struct{}
	// failed is touched only by the running sync.
	failed map[string]string
	mu     sync.Mutex
	status SyncStatus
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

// Sync runs one sync now and waits for it.
func (s *Syncer) Sync(ctx context.Context) (SyncResult, error) {
	if !s.begin() {
		return SyncResult{}, ErrBusy
	}
	return s.run(ctx), nil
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

func (s *Syncer) run(ctx context.Context) SyncResult {
	result := SyncResult{StartedAt: s.Status().StartedAt, Outcome: "succeeded"}
	stats, err := s.sync(ctx)
	result.FinishedAt, result.Stats = time.Now().UnixMilli(), stats
	if err != nil {
		result.Outcome, result.Error = "failed", err.Error()
		slog.Error("Sync legacy Studio", "error", err)
	} else {
		slog.Info("Synced legacy Studio", "media", stats.Media, "removed", stats.Removed, "mismatches", stats.MismatchCount())
		s.hub.Publish(0, "legacy.imported", nil)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.status = SyncStatus{Last: &result}
	return result
}

func (s *Syncer) sync(ctx context.Context) (Stats, error) {
	if err := differentTarget(s.source, s.dataDir); err != nil {
		return Stats{}, err
	}
	scratch, err := snapshotDir(s.dataDir)
	if err != nil {
		return Stats{}, err
	}
	return run(ctx, options{from: s.source, scratch: scratch, db: s.db, files: s.files, progress: progressLog{}, failed: s.failed})
}

type progressLog struct{}

func (progressLog) Write(p []byte) (int, error) {
	slog.Info("Sync legacy Studio", "progress", strings.TrimSpace(string(p)))
	return len(p), nil
}
