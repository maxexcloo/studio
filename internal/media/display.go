package media

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

// DisplayEdge is the long edge of the viewer's display copy: a WebP of the whole picture, a
// fraction of the original's bytes. The viewer asks for the original only past it.
const DisplayEdge = 2560

const displaySuffix = ".display.webp"

// ErrNoDisplay says ffmpeg could not make an image's display copy, so the viewer shows its original.
var ErrNoDisplay = errors.New("Studio could not make a display copy")

// HasDisplay reports whether an item gets a display copy; videos and animated GIFs show the original.
func HasDisplay(item store.Media) bool { return item.Kind == "image" && item.MIME != "image/gif" }

// Display opens an image's display copy, kept until its original goes. MakeDisplays usually
// made it already; otherwise the request makes it, or waits for the copy being made.
func (f *Files) Display(ctx context.Context, record store.Media) (*os.File, error) {
	cached := f.derivedPath(record.Path, displaySuffix)
	if cached == "" {
		return nil, os.ErrNotExist
	}
	if file, err := os.Open(cached); !errors.Is(err, os.ErrNotExist) {
		return file, err
	}
	if err := f.makeDisplay(ctx, record.Path, true); err != nil {
		return nil, err
	}
	return os.Open(cached)
}

func display(ctx context.Context, input, output string) error {
	return webp(ctx, input, output, DisplayEdge, 80)
}

// makeDisplay makes the display copy of the original at path unless it exists or is being made,
// in which case it waits for that copy.
func (f *Files) makeDisplay(ctx context.Context, path string, request bool) error {
	f.displayMu.Lock()
	if f.failed[path] {
		f.displayMu.Unlock()
		return ErrNoDisplay
	}
	if done, ok := f.making[path]; ok {
		f.displayMu.Unlock()
		select {
		case <-done:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	done := make(chan struct{})
	f.making[path] = done
	if request {
		f.requests++
	}
	f.displayMu.Unlock()
	defer func() {
		f.displayMu.Lock()
		delete(f.making, path)
		if request {
			f.requests--
		}
		f.displayMu.Unlock()
		close(done)
	}()

	cached := f.derivedPath(path, displaySuffix)
	if _, err := os.Stat(cached); !errors.Is(err, os.ErrNotExist) {
		return err
	}
	source, err := f.original(store.Media{Path: path})
	if err != nil {
		return err
	}
	dir, err := os.MkdirTemp(f.root, ".staging-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	staged := filepath.Join(dir, "display.webp")
	if err := f.display(ctx, source, staged); err != nil {
		if ctx.Err() != nil {
			return err
		}
		f.displayMu.Lock()
		f.failed[path] = true
		f.displayMu.Unlock()
		return fmt.Errorf("%w: %w", ErrNoDisplay, err)
	}
	return f.keepDisplay(ctx, path, staged, cached)
}

// keepDisplay caches a display copy unless its original was removed while it was made.
func (f *Files) keepDisplay(ctx context.Context, path, staged, cached string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if inUse, err := f.db.MediaPathInUse(ctx, path); err != nil || !inUse {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(cached), 0o700); err != nil {
		return err
	}
	return os.Rename(staged, cached)
}

// queueDisplays asks MakeDisplays for the display copies of new media.
func (f *Files) queueDisplays(records ...store.Media) {
	f.displayMu.Lock()
	for _, record := range records {
		if HasDisplay(record) {
			f.queued = append(f.queued, record.Path)
		}
	}
	f.displayMu.Unlock()
	select {
	case f.wake <- struct{}{}:
	default:
	}
}

// YieldDisplays makes MakeDisplays wait while busy reports other heavy work, such as a legacy sync.
func (f *Files) YieldDisplays(busy func() bool) { f.busy = busy }

// MakeDisplays makes display copies ahead of the viewer: those of new images first, then,
// newest first, any stored image's that is missing. It makes one at a time, rests as long as
// each took, and waits while a request makes one or other heavy work runs.
func (f *Files) MakeDisplays(ctx context.Context) {
	before, backfill := int64(math.MaxInt64), true
	var page []store.Media
	made := 0
	slog.Info("Start making display copies")
	for ctx.Err() == nil {
		path, ok := f.nextQueued()
		if !ok && backfill {
			if len(page) == 0 {
				var err error
				if page, err = f.db.MediaBefore(ctx, before, 500); err != nil {
					if ctx.Err() == nil {
						slog.Error("list media for display copies", "error", err)
					}
					return
				}
				if len(page) == 0 {
					backfill = false
					slog.Info("Made display copies", "made", made)
					continue
				}
				before = page[len(page)-1].ID
			}
			if HasDisplay(page[0]) {
				path, ok = page[0].Path, true
			}
			page = page[1:]
		}
		if !ok {
			if !backfill {
				select {
				case <-ctx.Done():
				case <-f.wake:
				}
			}
			continue
		}
		if _, err := os.Stat(f.derivedPath(path, displaySuffix)); !errors.Is(err, os.ErrNotExist) {
			continue
		}
		for f.displaysBusy() {
			if !rest(ctx, time.Second) {
				return
			}
		}
		start := time.Now()
		if err := f.makeDisplay(ctx, path, false); err != nil {
			if ctx.Err() == nil {
				slog.Warn("make display copy", "path", path, "error", err)
			}
		} else if made++; made%1000 == 0 {
			slog.Info("Making display copies", "made", made, "backfill", backfill, "before", before)
		}
		rest(ctx, time.Since(start))
	}
}

func (f *Files) nextQueued() (string, bool) {
	f.displayMu.Lock()
	defer f.displayMu.Unlock()
	if len(f.queued) == 0 {
		return "", false
	}
	path := f.queued[0]
	f.queued = f.queued[1:]
	return path, true
}

func (f *Files) displaysBusy() bool {
	f.displayMu.Lock()
	requests := f.requests
	f.displayMu.Unlock()
	return requests > 0 || f.busy != nil && f.busy()
}

// rest waits for d and reports false if ctx ends first.
func rest(ctx context.Context, d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}
