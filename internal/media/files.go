// Package media keeps the gallery's files on disk: taking them in, the copies made from them (thumbnails, display
// copies, frames, waveforms), what their metadata says, clip edits, export and removal.
package media

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"golang.org/x/sync/errgroup"
)

type Input struct {
	Record items.Media
	Body   io.ReadCloser
	// FallbackMeta fills in the prompt and generation settings when the file itself carries none
	// (such as a Reddit post or OP comment that shared its prompt beside a JPEG).
	FallbackMeta *AIMetadata
}

type Files struct {
	db        *store.Store
	hub       *events.Hub
	root      string
	dir       *os.Root
	thumbnail func(context.Context, string, string) error
	// remoteThumbnail makes another site's picture's, larger as Browse shows them larger.
	remoteThumbnail func(context.Context, string, string) error
	display         func(context.Context, string, string) error
	playback        func(context.Context, string, string) error
	clean           func(ctx context.Context, mime, input, output string) error
	// cleaning bounds the clean copies made at once, as public pages ask for them.
	cleaning chan struct{}
	// encoding bounds the display and playback copies made at once.
	encoding chan struct{}
	mu       sync.Mutex
	// wake and the fields displayMu guards serve MakeDisplays; making holds the derived files
	// being made, each channel closed once it is.
	wake      chan struct{}
	displayMu sync.Mutex
	making    map[string]chan struct{}
	// settled holds the derived files that don't get made, decided once per run: nil for a video
	// that plays as it is, which the store keeps too, else why ffmpeg could not make the copy. Those
	// asked for longest ago are forgotten, and tried again if asked for.
	settled  settled
	queued   []items.Media
	requests int
	remote   remoteThumbs
	// Public fetches URL imports.
	Public *http.Client
	// hashing bounds the ThumbHashes made while thumbnails are served.
	hashing chan struct{}
}

func New(root string, db *store.Store, hub *events.Hub) (*Files, error) {
	if err := os.MkdirAll(root, 0o700); err != nil {
		return nil, err
	}
	rootDir, err := os.OpenRoot(root)
	if err != nil {
		return nil, err
	}
	// Files a run that ended part-way left on their way in.
	for _, pattern := range []string{".staging-*", remoteDir + "/.*"} {
		names, err := fs.Glob(rootDir.FS(), pattern)
		if err != nil {
			return nil, err
		}
		for _, name := range names {
			if err := rootDir.RemoveAll(name); err != nil {
				return nil, err
			}
		}
	}
	f := &Files{db: db, hub: hub, root: root, dir: rootDir, thumbnail: thumbnail, remoteThumbnail: remoteThumbnail, display: display, playback: playback, clean: clean, cleaning: make(chan struct{}, 2),
		making: map[string]chan struct{}{}, encoding: make(chan struct{}, encoders()), wake: make(chan struct{}, 1),
		remote: remoteThumbs{warming: make(chan struct{}, 4), limit: make(chan struct{}, 16), encode: make(chan struct{}, 4)}, hashing: make(chan struct{}, 2), Public: remote.PublicMediaClient()}
	return f, nil
}

// Close releases the underlying media directory handle.
func (f *Files) Close() error {
	if f.dir == nil {
		return nil
	}
	return f.dir.Close()
}

// hashSuffix names the tiny copy thumbnail leaves beside a staged thumbnail for its ThumbHash.
const hashSuffix = ".hash.png"

// thumbnail writes a stored item's, and from the same decoded frame the tiny copy its ThumbHash is
// worked out from, which would otherwise take an ffmpeg of its own.
func thumbnail(ctx context.Context, input, output string) error {
	return webp(ctx, input, output, 512, 75, "-map", "0:v:0", "-map_metadata", "-1", "-frames:v", "1", "-vf", hashScale,
		"-c:v", "png", "-f", "image2", "-update", "1", output+hashSuffix)
}

func remoteThumbnail(ctx context.Context, input, output string) error {
	return webp(ctx, input, output, RemoteEdge, 75)
}

// webp writes a WebP of input's first frame, its long edge at most edge.
// More holds ffmpeg's arguments for another output of the same input, made before it. It names ffmpeg's last
// complaint when it fails. The frame goes to WebP as RGB, as a grabbed one does (frame), so a clip's poster has its colours.
func webp(ctx context.Context, input, output string, edge, quality int, more ...string) error {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	var stderr bytes.Buffer
	args := append([]string{"-nostdin", "-v", "error", "-y",
		"-protocol_whitelist", "file", "-threads", "1", "-i", input}, more...)
	args = append(args, "-map", "0:v:0", "-map_metadata", "-1", "-frames:v", "1", "-filter_threads", "1", "-vf",
		fmt.Sprintf("scale=w='min(%d,iw)':h='min(%[1]d,ih)':force_original_aspect_ratio=decrease", edge),
		"-c:v", "libwebp", "-pix_fmt", "bgra", "-quality", fmt.Sprint(quality), "-threads", "1", "-f", "webp", output)
	cmd := exec.CommandContext(ctx, "ffmpeg", args...)
	cmd.Stderr = &stderr
	err := cmd.Run()
	if lines := strings.Split(strings.TrimSpace(stderr.String()), "\n"); err != nil && lines[0] != "" {
		return fmt.Errorf("%w: %s", err, lines[len(lines)-1])
	}
	return err
}

// waveform writes audio's picture: its embedded cover where it has one, otherwise its waveform.
func waveform(ctx context.Context, input, output string) error {
	if webp(ctx, input, output, 512, 75) == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	var stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-y",
		"-protocol_whitelist", "file", "-threads", "1", "-i", input,
		"-filter_complex", "showwavespic=s=512x256:colors=0x8a8a8a", "-frames:v", "1",
		"-c:v", "libwebp", "-quality", "75", "-f", "webp", output)
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("%w: %s", err, strings.TrimSpace(stderr.String()))
	}
	return nil
}

// ErrNoMedia is a run that ended without a result.
var ErrNoMedia = errors.New("Generation returned no media")

var ErrThumbnail = errors.New("Studio could not make a thumbnail")

type staged struct {
	record      items.Media
	file, thumb string
	finished    bool
}

// stage keeps an arriving file as the batch's item at index, leaving nothing behind when it fails, so the
// same item can be tried again.
func (f *Files) stage(ctx context.Context, dir string, index int, in Input) (item staged, err error) {
	item = staged{record: in.Record, file: filepath.Join(dir, fmt.Sprint(index)), thumb: filepath.Join(dir, fmt.Sprint(index)+".webp")}
	file, err := os.OpenFile(item.file, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return item, err
	}
	defer func() {
		if err != nil {
			os.Remove(item.file)
		}
	}()
	hash := sha256.New()
	size, err := io.Copy(io.MultiWriter(file, hash), in.Body)
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return item, err
	}
	if size == 0 {
		return item, errors.New("Empty generated media")
	}
	if item.record.MIME == "image/heic" {
		if err := jpegFromHEIC(ctx, item.file); err != nil {
			return item, err
		}
		converted, err := os.Open(item.file)
		if err != nil {
			return item, err
		}
		hash.Reset()
		size, err = io.Copy(hash, converted)
		converted.Close()
		if err != nil {
			return item, err
		}
		item.record.MIME = "image/jpeg"
	}
	keepAIMetadata(&item.record, item.file)
	if in.FallbackMeta != nil {
		applyAIMetadata(&item.record, *in.FallbackMeta)
	}
	digest := hex.EncodeToString(hash.Sum(nil))
	item.record.Path = filepath.Join(digest[:2], digest)
	item.record.Bytes = size
	return item, nil
}

// finish sizes a staged item that arrived without its size and makes its thumbnail, once however
// often its batch is committed.
func (f *Files) finish(ctx context.Context, item *staged) error {
	if item.finished {
		return nil
	}
	if item.record.MIME == "image/jpeg" {
		if width, height, err := jpegSize(item.file); err == nil {
			item.record.Width, item.record.Height = width, height
		}
	}
	// Uploads, imports and cloud results arrive without a size, and videos and audio without a length, which Animate's extend and the viewer need.
	if item.record.Width <= 0 || item.record.Height <= 0 || item.record.Kind != "image" && item.record.Duration <= 0 {
		if probed, err := probeMedia(ctx, item.file); err == nil {
			item.record.Duration = cmp.Or(item.record.Duration, probed.duration)
			item.record.Width = cmp.Or(item.record.Width, probed.width)
			item.record.Height = cmp.Or(item.record.Height, probed.height)
		}
	}
	picture := f.thumbnail
	if item.record.Kind == "audio" {
		picture = waveform
	}
	err := picture(ctx, item.file, item.thumb)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrThumbnail, err)
	}
	// Audio takes its picture's size, so tiles and the viewer lay it out as they do any other item.
	if item.record.Kind == "audio" && item.record.Width <= 0 {
		if probed, err := probeMedia(ctx, item.thumb); err == nil {
			item.record.Width, item.record.Height = probed.width, probed.height
		}
	}
	// A placeholder is nice to have; a missing one is made when the thumbnail is first served.
	if item.record.Thumbhash, err = readThumbHash(item.thumb + hashSuffix); err != nil {
		item.record.Thumbhash, _ = thumbHash(ctx, item.thumb)
	}
	thumb, err := os.Stat(item.thumb)
	if err != nil {
		return err
	}
	item.record.Bytes += thumb.Size()
	item.finished = true
	return nil
}

type Batch struct {
	files *Files
	dir   string
	items []staged
}

func (f *Files) NewBatch() (*Batch, error) {
	dir, err := os.MkdirTemp(f.root, ".staging-")
	if err != nil {
		return nil, err
	}
	return &Batch{files: f, dir: dir}, nil
}

// Add stores an item's file as it arrives; Commit makes its thumbnail.
func (b *Batch) Add(ctx context.Context, input Input) error {
	defer input.Body.Close()
	item, err := b.files.stage(ctx, b.dir, len(b.items), input)
	if err != nil {
		return err
	}
	b.items = append(b.items, item)
	return nil
}

// finish makes the thumbnails of the items Add stored, a few at a time.
func (b *Batch) finish(ctx context.Context) error {
	group, ctx := errgroup.WithContext(ctx)
	group.SetLimit(encoders())
	for i := range b.items {
		group.Go(func() error { return b.files.finish(ctx, &b.items[i]) })
	}
	return group.Wait()
}

// encoders is how many ffmpegs one kind of work runs at once: up to four, and never one alone, so a
// video's playback copy, which takes minutes, leaves room for the picture someone is waiting for.
func encoders() int { return max(2, min(runtime.GOMAXPROCS(0), 4)) }

func (b *Batch) Close() { os.RemoveAll(b.dir) }

// Commit moves a batch's items into storage and the gallery as job's results. One that fails leaves the
// batch as it was, to commit again.
func (f *Files) Commit(ctx context.Context, job jobs.Job, batch *Batch) (jobs.Job, error) {
	if len(batch.items) == 0 {
		return job, ErrNoMedia
	}
	if err := batch.finish(ctx); err != nil {
		return job, err
	}
	f.mu.Lock()
	records := make([]items.Media, 0, len(batch.items))
	for _, item := range batch.items {
		records = append(records, item.record)
	}
	if err := f.installPending(ctx, batch, records); err != nil {
		f.mu.Unlock()
		return job, err
	}
	updated, err := f.db.Jobs.CompleteJob(ctx, job, records)
	if err != nil {
		f.removeUnused(ctx, records)
		f.mu.Unlock()
		return job, err
	}
	f.mu.Unlock()
	f.queueDisplays(records...)
	for _, m := range records {
		items.MediaCreated.Publish(f.hub.Publish, m.AccountID, m)
	}
	if job.Kind == "upscale" && job.ParentID != nil {
		if source, err := f.db.Items.Media(ctx, job.AccountID, *job.ParentID); err == nil {
			items.MediaUpdated.Publish(f.hub.Publish, source.AccountID, source)
		}
	}
	return updated, nil
}

func (f *Files) installPending(ctx context.Context, batch *Batch, records []items.Media) error {
	if err := f.db.Items.RecordPendingBlobs(ctx, records); err != nil {
		return err
	}
	for _, item := range batch.items {
		if err := f.install(item); err != nil {
			f.removeUnused(ctx, records)
			return err
		}
	}
	return nil
}

func (f *Files) install(item staged) error {
	if err := f.dir.MkdirAll(filepath.Dir(item.record.Path), 0o700); err != nil {
		return err
	}
	fileRel, err := filepath.Rel(f.root, item.file)
	if err != nil {
		return err
	}
	if err := f.dir.Link(fileRel, item.record.Path); err != nil && !errors.Is(err, os.ErrExist) {
		return err
	}
	thumbRel, err := filepath.Rel(f.root, item.thumb)
	if err != nil {
		return err
	}
	if err := f.dir.Link(thumbRel, item.record.Path+".webp"); err != nil && !errors.Is(err, os.ErrExist) {
		return err
	}
	return nil
}

func (f *Files) thumbPath(path string) string { return f.derivedPath(path, ".webp") }

// derivedPath names a file made from an original, kept beside it in Studio's storage.
func (f *Files) derivedPath(path, suffix string) string {
	return filepath.Join(f.root, path+suffix)
}

func (f *Files) Open(record items.Media, thumb bool) (*os.File, error) {
	if thumb {
		return f.dir.Open(record.Path + ".webp")
	}
	return f.dir.Open(record.Path)
}

// FileName is the name an original arrived with, kept in its source metadata, else the name Download
// saves it under.
func FileName(record items.Media) string {
	var params struct{ FileName string }
	if json.Unmarshal(record.SourceMetadata, &params) == nil {
		if name := strings.TrimSpace(params.FileName); name != "" && name != "." && name != ".." && !strings.ContainsAny(name, `/\`) {
			return name
		}
	}
	_, subtype, _ := strings.Cut(record.MIME, "/")
	return fmt.Sprintf("studio-%d.%s", record.ID, strings.Replace(cmp.Or(subtype, "bin"), "jpeg", "jpg", 1))
}

// original names the original file for ffmpeg.
func (f *Files) original(record items.Media) string { return filepath.Join(f.root, record.Path) }

func (f *Files) removeUnused(ctx context.Context, records []items.Media) {
	for _, m := range records {
		_ = f.cleanBlob(context.WithoutCancel(ctx), m.Path)
	}
}

func (f *Files) cleanBlob(ctx context.Context, path string) error {
	inUse, err := f.db.Items.MediaPathInUse(ctx, path)
	if err != nil {
		return err
	}
	if inUse {
		return f.db.Items.ClearPendingBlob(ctx, path)
	}
	names := []string{path + ".webp", path + displaySuffix, path + playbackSuffix, path + cleanSuffix, path + peaksSuffix, path}
	var failures []error
	for _, name := range names {
		if err := f.dir.Remove(name); err != nil && !errors.Is(err, os.ErrNotExist) {
			failures = append(failures, err)
		}
	}
	if err := errors.Join(failures...); err != nil {
		return err
	}
	return f.db.Items.ClearPendingBlob(ctx, path)
}
