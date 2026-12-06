package media

import (
	"context"
	"errors"
	"os"
	"path/filepath"

	"github.com/maxexcloo/studio/internal/store"
)

// DisplayEdge is the long edge of the viewer's display copy: a WebP of the whole picture, a
// fraction of the original's bytes. The viewer asks for the original only past it.
const DisplayEdge = 2560

const displaySuffix = ".display.webp"

// HasDisplay reports whether an item gets a display copy; videos and animated GIFs show the original.
func HasDisplay(item store.Media) bool { return item.Kind == "image" && item.MIME != "image/gif" }

// Display opens an image's display copy, made on first use and kept until its original goes.
func (f *Files) Display(ctx context.Context, record store.Media) (*os.File, error) {
	cached := f.derivedPath(record.Path, displaySuffix)
	if cached == "" {
		return nil, os.ErrNotExist
	}
	if file, err := os.Open(cached); !errors.Is(err, os.ErrNotExist) {
		return file, err
	}
	source, err := f.original(record)
	if err != nil {
		return nil, err
	}
	dir, err := os.MkdirTemp(f.root, ".staging-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	staged := filepath.Join(dir, "display.webp")
	if err := f.display(ctx, source, staged); err != nil {
		return nil, err
	}
	file, err := os.Open(staged)
	if err != nil {
		return nil, err
	}
	// The open file still serves this request once the staging folder goes.
	if err := f.keepDisplay(ctx, record.Path, staged, cached); err != nil {
		file.Close()
		return nil, err
	}
	return file, nil
}

func display(ctx context.Context, input, output string) error {
	return webp(ctx, input, output, DisplayEdge, 80)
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
