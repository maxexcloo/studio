package media

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"image"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func limitedFiles(t *testing.T) (*Files, accounts.Account, *events.Hub) {
	t.Helper()
	dir := t.TempDir()
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	hub := events.New()
	files, err := New(filepath.Join(dir, "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = files.Close() })
	files.thumbnail = func(_ context.Context, _, output string) error { return os.WriteFile(output, []byte("thumb"), 0o600) }
	account, err := db.Accounts.Account(t.Context(), "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	return files, account, hub
}

func savePicture(t *testing.T, files *Files, account int64, body string) items.Media {
	t.Helper()
	item, err := files.Ingest(t.Context(), body, Input{Record: items.Media{AccountID: account, Kind: "image", MIME: "image/png"}, Body: io.NopCloser(strings.NewReader(body))})
	if err != nil {
		t.Fatal(err)
	}
	return item
}

func TestDisplayCopiesMadeAtOnceAreBounded(t *testing.T) {
	t.Parallel()
	files, account, _ := limitedFiles(t)
	limit := cap(files.encoding)
	if limit < 2 || limit > 4 {
		t.Fatalf("%d copies at once", limit)
	}
	var running, most atomic.Int32
	full, release := make(chan struct{}), make(chan struct{})
	files.display = func(_ context.Context, _, output string) error {
		n := running.Add(1)
		defer running.Add(-1)
		for old := most.Load(); n > old && !most.CompareAndSwap(old, n); old = most.Load() {
		}
		if int(n) == limit {
			close(full)
		}
		<-release
		return os.WriteFile(output, []byte("display"), 0o600)
	}
	done := make(chan error)
	for i := range limit {
		item := savePicture(t, files, account.ID, fmt.Sprint("picture ", i))
		go func() { done <- files.makeDisplay(t.Context(), item, displaySuffix, true) }()
	}
	<-full
	// A request that leaves while it waits gives up its place.
	last := savePicture(t, files, account.ID, "last")
	leaving, leave := context.WithTimeout(t.Context(), 20*time.Millisecond)
	defer leave()
	if err := files.makeDisplay(leaving, last, displaySuffix, true); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("a copy past the limit: %v", err)
	}
	files.display = func(_ context.Context, _, output string) error { return os.WriteFile(output, []byte("display"), 0o600) }
	close(release)
	for range limit {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	if int(most.Load()) != limit {
		t.Fatalf("made %d at once, want %d", most.Load(), limit)
	}
	if err := files.makeDisplay(t.Context(), last, displaySuffix, true); err != nil {
		t.Fatal(err)
	}
}

func TestSettledForgetsTheLeastRecentlyAskedFor(t *testing.T) {
	t.Parallel()
	var s settled
	s.put("first", nil)
	s.put("second", ErrNoDisplay)
	for i := range settledMost - 2 {
		s.put(fmt.Sprint(i), nil)
	}
	if _, ok := s.get("first"); !ok {
		t.Fatal("forgot one too soon")
	}
	s.put("one more", nil)
	if _, ok := s.get("second"); ok || len(s.items) != settledMost || s.use.Len() != settledMost {
		t.Fatalf("kept %d of %d", len(s.items), settledMost)
	}
	if err, ok := s.get("first"); !ok || err != nil {
		t.Fatal("forgot one asked for since")
	}
}

func TestDeleteAllTellsOfEachItem(t *testing.T) {
	t.Parallel()
	files, account, hub := limitedFiles(t)
	ctx := t.Context()
	var listed []items.Media
	for i := range 5 {
		listed = append(listed, savePicture(t, files, account.ID, fmt.Sprint("picture ", i)))
	}
	// The second is the first's upscaled copy, and the fourth the third's, which shows it.
	if err := files.db.Write(ctx, func(tx *sql.Tx) error {
		for _, i := range []int{0, 2} {
			if _, err := tx.Exec("UPDATE media SET parent_id=?, action='upscale', hidden=1 WHERE id=?", listed[i].ID, listed[i+1].ID); err != nil {
				return err
			}
			if _, err := tx.Exec("UPDATE media SET upscale_id=? WHERE id=?", listed[i+1].ID, listed[i].ID); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	var deleted, updated []int64
	items.MediaDeleted.Observe(hub, func(_ int64, m events.RemovedID) { deleted = append(deleted, m.ID) })
	items.MediaUpdated.Observe(hub, func(_ int64, m items.Media) { updated = append(updated, m.ID) })
	failed := files.DeleteAll(ctx, account.ID, []int64{listed[0].ID, listed[1].ID, listed[3].ID, 999})
	if len(failed) != 1 || !errors.Is(failed[999], sql.ErrNoRows) {
		t.Fatalf("failed: %v", failed)
	}
	slices.Sort(deleted)
	if want := []int64{listed[0].ID, listed[1].ID, listed[3].ID}; !slices.Equal(deleted, want) {
		t.Errorf("told of %v deleted, want %v", deleted, want)
	}
	if want := []int64{listed[2].ID}; !slices.Equal(updated, want) {
		t.Errorf("told of %v updated, want %v", updated, want)
	}
	for i, item := range listed {
		_, err := os.Stat(files.original(item))
		if kept := i == 2 || i == 4; kept != (err == nil) {
			t.Errorf("item %d's file kept: %v, want %v", i, err == nil, kept)
		}
	}
	if left, err := files.db.Items.Media(ctx, account.ID, listed[2].ID); err != nil || left.UpscaleID != nil {
		t.Errorf("the item that showed a deleted copy: %+v %v", left.UpscaleID, err)
	}
}

// The tiny copy the thumbnail leaves gives the hash the thumbnail itself would, or near it.
func TestThumbnailLeavesItsHash(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	picture := image.NewRGBA(image.Rect(0, 0, 640, 320))
	for i := range picture.Pix {
		picture.Pix[i] = byte(i / 4 % 640 * 255 / 640)
		if i%4 == 3 {
			picture.Pix[i] = 255
		}
	}
	file, err := os.Create(filepath.Join(dir, "in.png"))
	if err != nil {
		t.Fatal(err)
	}
	if err := errors.Join(png.Encode(file, picture), file.Close()); err != nil {
		t.Fatal(err)
	}
	thumb := filepath.Join(dir, "thumb.webp")
	if err := thumbnail(t.Context(), file.Name(), thumb); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(thumb); err != nil || info.Size() == 0 {
		t.Fatalf("no thumbnail: %v", err)
	}
	left, err := readThumbHash(thumb + hashSuffix)
	if err != nil {
		t.Fatal(err)
	}
	made, err := thumbHash(t.Context(), thumb)
	if err != nil || len(left) != len(made) || left == "" {
		t.Fatalf("hash %q, from the thumbnail %q: %v", left, made, err)
	}
}
