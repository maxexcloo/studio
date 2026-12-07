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
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/store"
)

type Input struct {
	Record store.Media
	Body   io.ReadCloser
}

type Files struct {
	db   *store.Store
	hub  *events.Hub
	root string
	// legacy is the read-only legacy data folder, or empty.
	legacy    string
	thumbnail func(context.Context, string, string) error
	display   func(context.Context, string, string) error
	mu        sync.Mutex
	// busy, wake and the fields displayMu guards serve MakeDisplays; making holds the paths
	// whose display copy is being made, each channel closed once it is.
	busy      func() bool
	wake      chan struct{}
	displayMu sync.Mutex
	making    map[string]chan struct{}
	// failed holds the originals ffmpeg could not make a display copy of, tried once per run.
	failed   map[string]bool
	queued   []string
	requests int
}

func New(root string, db *store.Store, hub *events.Hub) (*Files, error) {
	if err := os.MkdirAll(root, 0o700); err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil, err
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".staging-") {
			if err := os.RemoveAll(filepath.Join(root, entry.Name())); err != nil {
				return nil, err
			}
		}
	}
	f := &Files{db: db, hub: hub, root: root, thumbnail: thumbnail, display: display,
		making: map[string]chan struct{}{}, failed: map[string]bool{}, wake: make(chan struct{}, 1)}
	return f, nil
}

func thumbnail(ctx context.Context, input, output string) error {
	return webp(ctx, input, output, 512, 75)
}

// webp writes a WebP of input's first frame, its long edge at most edge.
// It names ffmpeg's last complaint when it fails.
func webp(ctx context.Context, input, output string, edge, quality int) error {
	var stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-y",
		"-protocol_whitelist", "file", "-threads", "1", "-i", input,
		"-map", "0:v:0", "-frames:v", "1", "-filter_threads", "1", "-vf",
		fmt.Sprintf("scale=w='min(%d,iw)':h='min(%[1]d,ih)':force_original_aspect_ratio=decrease", edge),
		"-c:v", "libwebp", "-quality", fmt.Sprint(quality), "-threads", "1", "-f", "webp", output)
	cmd.Stderr = &stderr
	err := cmd.Run()
	if lines := strings.Split(strings.TrimSpace(stderr.String()), "\n"); err != nil && lines[0] != "" {
		return fmt.Errorf("%w: %s", err, lines[len(lines)-1])
	}
	return err
}

var ErrThumbnail = errors.New("Studio could not make a thumbnail")

type staged struct {
	record      store.Media
	file, thumb string
}

func (f *Files) stage(ctx context.Context, dir string, index int, in Input) (staged, error) {
	item := staged{record: in.Record, file: filepath.Join(dir, fmt.Sprint(index)), thumb: filepath.Join(dir, fmt.Sprint(index)+".webp")}
	file, err := os.OpenFile(item.file, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return item, err
	}
	hash := sha256.New()
	size, err := io.Copy(io.MultiWriter(file, hash), in.Body)
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return item, err
	}
	if size == 0 {
		return item, errors.New("empty generated media")
	}
	// Uploads and imports arrive without a length, which Animate's extend and the viewer need.
	if item.record.Kind == "video" && (item.record.Duration <= 0 || item.record.Width <= 0) {
		if probed, err := probeVideo(ctx, item.file); err == nil {
			item.record.Duration = cmp.Or(item.record.Duration, probed.duration)
			item.record.Width = cmp.Or(item.record.Width, probed.width)
			item.record.Height = cmp.Or(item.record.Height, probed.height)
		}
	}
	digest := hex.EncodeToString(hash.Sum(nil))
	item.record.Path = filepath.Join(digest[:2], digest)
	err = f.thumbnail(ctx, item.file, item.thumb)
	if err != nil {
		return item, fmt.Errorf("%w: %w", ErrThumbnail, err)
	}
	thumb, err := os.Stat(item.thumb)
	item.record.Bytes = size + thumb.Size()
	return item, err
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

func (b *Batch) Add(ctx context.Context, input Input) error {
	defer input.Body.Close()
	item, err := b.files.stage(ctx, b.dir, len(b.items), input)
	if err != nil {
		return err
	}
	b.items = append(b.items, item)
	return nil
}

func (b *Batch) Close() { os.RemoveAll(b.dir) }

func (f *Files) Commit(ctx context.Context, job store.Job, batch *Batch) (store.Job, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(batch.items) == 0 {
		return job, errors.New("generation returned no media")
	}
	records := make([]store.Media, 0, len(batch.items))
	for _, item := range batch.items {
		records = append(records, item.record)
	}
	if err := f.installPending(ctx, batch, records); err != nil {
		return job, err
	}
	updated, err := f.db.CompleteJob(ctx, job, records)
	if err != nil {
		f.removeUnused(ctx, records)
		return job, err
	}
	f.queueDisplays(records...)
	for _, m := range records {
		f.hub.Publish(m.AccountID, "media.created", m)
	}
	if job.Kind == "upscale" && job.ParentID != nil {
		if source, err := f.db.Media(ctx, job.AccountID, *job.ParentID); err == nil {
			f.hub.Publish(source.AccountID, "media.updated", source)
		}
	}
	return updated, nil
}

func (f *Files) installPending(ctx context.Context, batch *Batch, records []store.Media) error {
	if err := f.db.RecordPendingBlobs(ctx, records); err != nil {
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
	path := filepath.Join(f.root, item.record.Path)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	if err := os.Link(item.file, path); err != nil && !errors.Is(err, os.ErrExist) {
		return err
	}
	if err := os.Link(item.thumb, path+".webp"); err != nil && !errors.Is(err, os.ErrExist) {
		return err
	}
	return nil
}

const (
	// LegacyPrefix marks a media path relative to the read-only legacy media folder.
	LegacyPrefix = "legacy:"
	// LegacyImports starts a legacy path in legacy's imported-images folder instead; no
	// legacy media path starts with a dot.
	LegacyImports = ".imported-images/"
)

// UseLegacy serves media imported by reference from the legacy data folder dir.
func (f *Files) UseLegacy(dir string) { f.legacy = dir }

// inLegacy runs use on the legacy folder holding a legacy path, confined to that folder, and
// the path's name there; ok is false for a path in Studio's storage. The folder opens for each
// use, as legacy may make it after Studio starts.
func (f *Files) inLegacy(path string, use func(root *os.Root, name string) error) (ok bool, err error) {
	name, ok := strings.CutPrefix(path, LegacyPrefix)
	if !ok {
		return false, nil
	}
	if f.legacy == "" {
		return true, os.ErrNotExist
	}
	dir := "media"
	if file, imported := strings.CutPrefix(name, LegacyImports); imported {
		dir, name = "imported-images", file
	}
	root, err := os.OpenRoot(filepath.Join(f.legacy, dir))
	if err != nil {
		return true, err
	}
	defer root.Close()
	return true, use(root, filepath.FromSlash(name))
}

func (f *Files) thumbPath(path string) string { return f.derivedPath(path, ".webp") }

// derivedPath names a file made from an original, kept beside it in Studio's storage.
func (f *Files) derivedPath(path, suffix string) string {
	if name, ok := strings.CutPrefix(path, LegacyPrefix); ok {
		if !filepath.IsLocal(name) {
			return ""
		}
		return filepath.Join(f.root, "legacy", filepath.FromSlash(name)+suffix)
	}
	return filepath.Join(f.root, path+suffix)
}

func (f *Files) Open(record store.Media, thumb bool) (*os.File, error) {
	if thumb {
		return os.Open(f.thumbPath(record.Path))
	}
	var file *os.File
	ok, err := f.inLegacy(record.Path, func(root *os.Root, name string) (err error) {
		file, err = root.Open(name)
		return err
	})
	if !ok {
		return os.Open(filepath.Join(f.root, record.Path))
	}
	return file, err
}

// FileName is the name an original arrived with, kept in params.fileName, else legacy's stored file
// name, else the name Download saves it under.
func FileName(record store.Media) string {
	var params struct{ FileName string }
	if json.Unmarshal(record.Params, &params) == nil && params.FileName != "" {
		return params.FileName
	}
	if legacy, ok := strings.CutPrefix(record.Path, LegacyPrefix); ok {
		return path.Base(legacy)
	}
	_, subtype, _ := strings.Cut(record.MIME, "/")
	return fmt.Sprintf("studio-%d.%s", record.ID, strings.Replace(cmp.Or(subtype, "bin"), "jpeg", "jpg", 1))
}

// original names the original file for ffmpeg.
func (f *Files) original(record store.Media) (string, error) {
	var original string
	ok, err := f.inLegacy(record.Path, func(root *os.Root, name string) error {
		original = filepath.Join(root.Name(), name)
		_, err := root.Stat(name)
		return err
	})
	if !ok {
		return filepath.Join(f.root, record.Path), nil
	}
	return original, err
}

func (f *Files) removeUnused(ctx context.Context, records []store.Media) {
	for _, m := range records {
		_ = f.cleanBlob(context.WithoutCancel(ctx), m.Path)
	}
}

func (f *Files) cleanBlob(ctx context.Context, path string) error {
	inUse, err := f.db.MediaPathInUse(ctx, path)
	if err != nil {
		return err
	}
	if inUse {
		return f.db.ClearPendingBlob(ctx, path)
	}
	names := []string{f.thumbPath(path), f.derivedPath(path, displaySuffix)}
	if !strings.HasPrefix(path, LegacyPrefix) {
		names = append(names, filepath.Join(f.root, path))
	}
	var failures []error
	for _, name := range names {
		if err := os.Remove(name); err != nil && !errors.Is(err, os.ErrNotExist) {
			failures = append(failures, err)
		}
	}
	if err := errors.Join(failures...); err != nil {
		return err
	}
	return f.db.ClearPendingBlob(ctx, path)
}
