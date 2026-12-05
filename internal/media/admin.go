package media

import (
	"context"
	"os"
	"path/filepath"
	"time"
)

// DeleteGallery purges every item of an account with its files: the items reach the end of
// their trash retention and the reaper, woken now, removes them.
func (f *Files) DeleteGallery(ctx context.Context, actor, account int64) (int64, error) {
	n, err := f.db.ExpireGallery(ctx, actor, account, time.Now().Add(-retention-time.Millisecond))
	if err == nil && n > 0 {
		select {
		case f.wake <- struct{}{}:
		default:
		}
	}
	return n, err
}

// Size is the bytes a stored file and its thumbnail take, 0 when missing. Paths name their
// content, so a measured size is kept.
func (f *Files) Size(path string) int64 {
	if size, ok := f.sizes.Load(path); ok {
		return size.(int64)
	}
	var total int64
	for _, name := range []string{path, path + ".webp"} {
		if info, err := os.Stat(filepath.Join(f.root, name)); err == nil {
			total += info.Size()
		}
	}
	if total > 0 {
		f.sizes.Store(path, total)
	}
	return total
}
