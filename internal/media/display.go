package media

import (
	"container/list"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store/items"
)

// DisplayEdge is the long edge of the viewer's display copy: a WebP of the whole picture, a
// fraction of the original's bytes. The viewer asks for the original only past it.
const DisplayEdge = 2560

const displaySuffix = ".display.webp"

// playbackSuffix names a video's display copy: an H.264 MP4 of a video some browsers can't play.
const playbackSuffix = ".playback.mp4"

// ErrNoDisplay says an item has no display copy, so the viewer shows its original.
var ErrNoDisplay = errors.New("Studio could not make a display copy")

// errPlays says a video plays everywhere as it is, so it gets no playback copy.
var errPlays = errors.New("video plays as it is")

// HasDisplay reports whether an item gets a display copy; animated GIFs and audio show the original.
func HasDisplay(item items.Media) bool { return displayName(item) != "" }

func displayName(item items.Media) string {
	switch {
	case item.Kind == "video":
		return playbackSuffix
	case item.Kind == "image" && item.MIME != "image/gif":
		return displaySuffix
	}
	return ""
}

// Display opens an item's display copy, kept until its original goes. MakeDisplays usually
// made it already; otherwise the request makes an image's, or waits for the copy being made.
// A video's is too heavy to make while a request waits, so only MakeDisplays makes it.
func (f *Files) Display(ctx context.Context, record items.Media) (*os.File, error) {
	suffix := displayName(record)
	if suffix == "" {
		return nil, ErrNoDisplay
	}
	name := record.Path + suffix
	if file, err := f.dir.Open(name); !errors.Is(err, os.ErrNotExist) {
		return file, err
	}
	if suffix == playbackSuffix {
		return nil, ErrNoDisplay
	}
	if err := f.makeDisplay(ctx, record, suffix, true); err != nil {
		return nil, err
	}
	return f.dir.Open(name)
}

func display(ctx context.Context, input, output string) error {
	return webp(ctx, input, output, DisplayEdge, 80)
}

// playback writes a video's playback copy, at most 1920 pixels a side with AAC sound, unless
// iPhones play the original: H.264 or HEVC (tagged hvc1) at 8-bit 4:2:0 in MP4 or QuickTime.
func playback(ctx context.Context, input, output string) error {
	probed, err := probeMedia(ctx, input)
	if err != nil {
		return err
	}
	if strings.Contains(probed.container, "mp4") && (probed.codec == "h264" || probed.codec == "hevc" && probed.tag == "hvc1") &&
		(probed.pixels == "yuv420p" || probed.pixels == "yuvj420p") {
		return errPlays
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	args := append([]string{"-nostdin", "-v", "error", "-protocol_whitelist", "file", "-threads", "2", "-i", input, "-filter_threads", "2",
		"-vf", "scale=w='min(1920,iw)':h='min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"}, h264...)
	return exec.CommandContext(ctx, "ffmpeg", append(args, "-map", "0:a:0?", "-c:a", "aac", output)...).Run()
}

// settledMost is how many derived files Studio remembers not to make.
const settledMost = 4096

// settled remembers the files asked for most recently, forgetting the one asked for longest ago.
type settled struct {
	items map[string]*list.Element
	use   list.List
}

type settlement struct {
	name string
	err  error
}

func (s *settled) get(name string) (error, bool) {
	kept, ok := s.items[name]
	if !ok {
		return nil, false
	}
	s.use.MoveToFront(kept)
	return kept.Value.(settlement).err, true
}

func (s *settled) put(name string, err error) {
	if s.items == nil {
		s.items = map[string]*list.Element{}
	}
	if kept, ok := s.items[name]; ok {
		s.use.Remove(kept)
	}
	s.items[name] = s.use.PushFront(settlement{name, err})
	if s.use.Len() > settledMost {
		delete(s.items, s.use.Remove(s.use.Back()).(settlement).name)
	}
}

// makeDisplay makes an item's display copy, or its clean one, unless it exists or is being made,
// in which case it waits for that copy.
func (f *Files) makeDisplay(ctx context.Context, item items.Media, suffix string, request bool) error {
	path, cached := item.Path, f.derivedPath(item.Path, suffix)
	f.displayMu.Lock()
	if err, ok := f.settled.get(cached); ok {
		f.displayMu.Unlock()
		return err
	}
	if done, ok := f.making[cached]; ok {
		f.displayMu.Unlock()
		select {
		case <-done:
			// The maker may have been cancelled; this call finds the copy or makes it.
			return f.makeDisplay(ctx, item, suffix, request)
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	done := make(chan struct{})
	f.making[cached] = done
	if request {
		f.requests++
	}
	f.displayMu.Unlock()
	defer func() {
		f.displayMu.Lock()
		delete(f.making, cached)
		if request {
			f.requests--
		}
		f.displayMu.Unlock()
		close(done)
	}()

	if _, err := os.Stat(cached); !errors.Is(err, os.ErrNotExist) {
		return err
	}
	maker, refusal, slots := f.display, ErrNoDisplay, f.encoding
	switch suffix {
	case playbackSuffix:
		maker = f.playback
	case cleanSuffix:
		maker, refusal = func(ctx context.Context, input, output string) error { return f.clean(ctx, item.MIME, input, output) }, ErrNoClean
		slots = f.cleaning
	}
	select {
	case slots <- struct{}{}:
		defer func() { <-slots }()
	case <-ctx.Done():
		return ctx.Err()
	}
	source := f.original(item)
	dir, err := os.MkdirTemp(f.root, ".staging-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	staged := filepath.Join(dir, "display"+filepath.Ext(suffix))
	if err := maker(ctx, source, staged); err != nil {
		if ctx.Err() != nil {
			return err
		}
		if errors.Is(err, errPlays) {
			err = f.db.Items.SetPlays(ctx, path)
		} else {
			err = fmt.Errorf("%w: %w", refusal, err)
		}
		f.displayMu.Lock()
		f.settled.put(cached, err)
		f.displayMu.Unlock()
		return err
	}
	return f.keepDisplay(ctx, path, staged, cached)
}

// keepDisplay caches a display copy unless its original was removed while it was made.
func (f *Files) keepDisplay(ctx context.Context, path, staged, cached string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if inUse, err := f.db.Items.MediaPathInUse(ctx, path); err != nil || !inUse {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(cached), 0o700); err != nil {
		return err
	}
	return os.Rename(staged, cached)
}

// queueDisplays asks MakeDisplays for the display copies of new media.
func (f *Files) queueDisplays(records ...items.Media) {
	f.displayMu.Lock()
	for _, record := range records {
		if HasDisplay(record) {
			f.queued = append(f.queued, record)
		}
	}
	f.displayMu.Unlock()
	select {
	case f.wake <- struct{}{}:
	default:
	}
}

// MakeDisplays makes display copies ahead of the viewer: those of new media first, then,
// newest first, any stored item's that is missing. It makes one at a time, rests as long as
// each took, and waits while a request makes one or other heavy work runs.
func (f *Files) MakeDisplays(ctx context.Context) {
	before, backfill := int64(math.MaxInt64), true
	var page []items.Media
	made := 0
	slog.Info("Start making display copies")
	for ctx.Err() == nil {
		item, ok := f.nextQueued()
		if !ok && backfill {
			if len(page) == 0 {
				var err error
				if page, err = f.db.Items.MediaBefore(ctx, before, 500); err != nil {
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
			item, ok = page[0], HasDisplay(page[0])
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
		path, suffix := item.Path, displayName(item)
		if _, err := os.Stat(f.derivedPath(path, suffix)); !errors.Is(err, os.ErrNotExist) {
			continue
		}
		for f.displaysBusy() {
			if !rest(ctx, time.Second) {
				return
			}
		}
		start := time.Now()
		if err := f.makeDisplay(ctx, item, suffix, false); err != nil {
			if ctx.Err() == nil {
				slog.Warn("make display copy", "path", path, "error", err)
			}
		} else if made++; made%1000 == 0 {
			slog.Info("Making display copies", "made", made, "backfill", backfill, "before", before)
		}
		rest(ctx, time.Since(start))
	}
}

func (f *Files) nextQueued() (items.Media, bool) {
	f.displayMu.Lock()
	defer f.displayMu.Unlock()
	if len(f.queued) == 0 {
		return items.Media{}, false
	}
	item := f.queued[0]
	f.queued = f.queued[1:]
	return item, true
}

func (f *Files) displaysBusy() bool {
	f.displayMu.Lock()
	requests := f.requests
	f.displayMu.Unlock()
	return requests > 0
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
