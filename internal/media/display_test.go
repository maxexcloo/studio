package media

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"image"
	"image/png"
	"io"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestDisplayCopy(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	dir := t.TempDir()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	files, err := New(filepath.Join(dir, "studio"), db, events.New())
	if err != nil {
		t.Fatal(err)
	}
	defer files.Close()
	made := 0
	files.display = func(ctx context.Context, input, output string) error {
		made++
		return display(ctx, input, output)
	}
	a, err := db.Accounts.Account(ctx, "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	var original bytes.Buffer
	picture := image.NewRGBA(image.Rect(0, 0, 4000, 2000))
	for i := range picture.Pix {
		picture.Pix[i] = byte(i * 7)
		if i%4 == 3 {
			picture.Pix[i] = 255
		}
	}
	if err := png.Encode(&original, picture); err != nil {
		t.Fatal(err)
	}
	item, err := files.Receive(ctx, io.NopCloser(bytes.NewReader(original.Bytes())), a.ID, "large.png", provenance.Origin{Kind: "upload"})
	if err != nil {
		t.Fatal(err)
	}

	for range 2 {
		file, err := files.Display(ctx, item)
		if err != nil {
			t.Fatal(err)
		}
		got, err := io.ReadAll(file)
		file.Close()
		if err != nil {
			t.Fatal(err)
		}
		// A lossy WebP: RIFF, WEBP, then a VP8 frame whose header holds 14-bit dimensions.
		if len(got) < 30 || string(got[8:16]) != "WEBPVP8 " {
			t.Fatalf("display copy is not a lossy WebP: % x", got[:min(16, len(got))])
		}
		width, height := binary.LittleEndian.Uint16(got[26:])&0x3fff, binary.LittleEndian.Uint16(got[28:])&0x3fff
		if width != DisplayEdge || height != DisplayEdge/2 || len(got) >= original.Len() {
			t.Fatalf("display copy is %dx%d in %d bytes, original %d bytes", width, height, len(got), original.Len())
		}
	}
	if made != 1 {
		t.Fatalf("display copy made %d times, want once", made)
	}

	if err := files.Delete(ctx, a.ID, item.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(files.derivedPath(item.Path, displaySuffix)); !os.IsNotExist(err) {
		t.Fatalf("delete kept the display copy: %v", err)
	}
}

func TestMakeDisplaysAhead(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	dir := t.TempDir()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Accounts.Account(ctx, "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	open := func() *Files {
		files, err := New(filepath.Join(dir, "studio"), db, events.New())
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = files.Close() })
		files.thumbnail = func(_ context.Context, _, output string) error {
			return os.WriteFile(output, []byte("fixture thumb"), 0o600)
		}
		return files
	}
	save := func(files *Files, kind, mime, body string) items.Media {
		item, err := files.Ingest(ctx, body, Input{
			Record: items.Media{AccountID: a.ID, Kind: kind, MIME: mime},
			Body:   io.NopCloser(strings.NewReader(body)),
		})
		if err != nil {
			t.Fatal(err)
		}
		return item
	}
	waitFor := func(files *Files, item items.Media) {
		for start := time.Now(); time.Since(start) < 5*time.Second; time.Sleep(10 * time.Millisecond) {
			if _, err := os.Stat(files.derivedPath(item.Path, displaySuffix)); err == nil {
				return
			}
		}
		t.Fatalf("no display copy of %d", item.ID)
	}

	// Stored before Studio made display copies ahead.
	before := open()
	older := save(before, "image", "image/png", "older image")
	video := save(before, "video", "video/webm", "video")
	plays := save(before, "video", "video/mp4", "plays")
	newer := save(before, "image", "image/png", "newer image")

	files := open()
	var mu sync.Mutex
	var made []string
	running := 0
	files.display = func(_ context.Context, input, output string) error {
		mu.Lock()
		running++
		if running > 1 {
			t.Error("display copies made at once")
		}
		made = append(made, filepath.Base(input))
		mu.Unlock()
		time.Sleep(5 * time.Millisecond)
		mu.Lock()
		running--
		mu.Unlock()
		return os.WriteFile(output, []byte("fixture display"), 0o600)
	}
	files.playback = func(_ context.Context, input, output string) error {
		if filepath.Base(input) == filepath.Base(plays.Path) {
			return errPlays
		}
		return os.WriteFile(output, []byte("fixture playback"), 0o600)
	}
	worker, stop := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		files.MakeDisplays(worker)
		close(done)
	}()
	defer func() {
		stop()
		<-done
	}()
	waitFor(files, older)
	waitFor(files, newer)

	saved := save(files, "image", "image/png", "saved image")
	waitFor(files, saved)
	// A video gets a playback copy only when it doesn't play as it is.
	for start := time.Now(); ; time.Sleep(10 * time.Millisecond) {
		if _, err := os.Stat(files.derivedPath(video.Path, playbackSuffix)); err == nil {
			break
		}
		if time.Since(start) > 5*time.Second {
			t.Fatal("no playback copy of the video")
		}
	}
	if file, err := files.Display(ctx, plays); !errors.Is(err, ErrNoDisplay) {
		file.Close()
		t.Fatalf("a video that plays as it is has a playback copy: %v", err)
	}
	// The next start leaves it out rather than probing it again.
	stored, err := db.Items.MediaBefore(ctx, math.MaxInt64, 10)
	if err != nil || len(stored) != 4 || slices.ContainsFunc(stored, func(item items.Media) bool { return item.ID == plays.ID }) {
		t.Fatalf("stored media to make display copies of: %v %v", stored, err)
	}
	mu.Lock()
	defer mu.Unlock()
	want := []string{filepath.Base(newer.Path), filepath.Base(older.Path), filepath.Base(saved.Path)}
	if !slices.Equal(made, want) {
		t.Fatalf("made %v, want %v", made, want)
	}
}

func TestDisplayRequestWaitsForCopyBeingMade(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	dir := t.TempDir()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	files, err := New(filepath.Join(dir, "studio"), db, events.New())
	if err != nil {
		t.Fatal(err)
	}
	defer files.Close()
	files.thumbnail = func(_ context.Context, _, output string) error {
		return os.WriteFile(output, []byte("fixture thumb"), 0o600)
	}
	a, err := db.Accounts.Account(ctx, "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	item, err := files.Ingest(ctx, "image", Input{
		Record: items.Media{AccountID: a.ID, Kind: "image", MIME: "image/png"},
		Body:   io.NopCloser(strings.NewReader("image")),
	})
	if err != nil {
		t.Fatal(err)
	}
	var made atomic.Int32
	started, release := make(chan struct{}), make(chan struct{})
	files.display = func(_ context.Context, _, output string) error {
		if made.Add(1) == 1 {
			close(started)
			<-release
		}
		return os.WriteFile(output, []byte("fixture display"), 0o600)
	}
	background := make(chan error)
	go func() { background <- files.makeDisplay(ctx, item, displaySuffix, false) }()
	<-started

	requested := make(chan error)
	go func() {
		file, err := files.Display(ctx, item)
		if err == nil {
			file.Close()
		}
		requested <- err
	}()
	select {
	case err := <-requested:
		t.Fatalf("request returned while the copy was being made: %v", err)
	case <-time.After(100 * time.Millisecond):
	}
	close(release)
	if err := <-background; err != nil {
		t.Fatal(err)
	}
	if err := <-requested; err != nil {
		t.Fatal(err)
	}
	if n := made.Load(); n != 1 {
		t.Fatalf("display copy made %d times, want once", n)
	}
}

func TestDisplayCopyOfUnreadableImageIsTriedOnce(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	dir := t.TempDir()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	files, err := New(filepath.Join(dir, "studio"), db, events.New())
	if err != nil {
		t.Fatal(err)
	}
	defer files.Close()
	files.thumbnail = func(_ context.Context, _, output string) error {
		return os.WriteFile(output, []byte("fixture thumb"), 0o600)
	}
	made := 0
	files.display = func(ctx context.Context, input, output string) error {
		made++
		return display(ctx, input, output)
	}
	a, err := db.Accounts.Account(ctx, "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	item, err := files.Ingest(ctx, "image", Input{
		Record: items.Media{AccountID: a.ID, Kind: "image", MIME: "image/png"},
		Body:   io.NopCloser(strings.NewReader("not an image")),
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = files.Display(ctx, item)
	// ffmpeg's own complaint follows its exit status (decimal on Unix, hex on Windows for negative codes).
	if !errors.Is(err, ErrNoDisplay) || !regexp.MustCompile(`exit status (?:0x[0-9a-f]+|\d+): \S`).MatchString(err.Error()) {
		t.Fatalf("first display = %v", err)
	}
	if _, err := files.Display(ctx, item); !errors.Is(err, ErrNoDisplay) || made != 1 {
		t.Fatalf("second display = %v after %d tries", err, made)
	}
}

func TestDisplayWaiterRemakesAfterCancelledMaker(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	dir := t.TempDir()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	files, err := New(filepath.Join(dir, "studio"), db, events.New())
	if err != nil {
		t.Fatal(err)
	}
	defer files.Close()
	a, err := db.Accounts.Account(ctx, "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	var original bytes.Buffer
	if err := png.Encode(&original, image.NewRGBA(image.Rect(0, 0, 64, 64))); err != nil {
		t.Fatal(err)
	}
	item, err := files.Receive(ctx, io.NopCloser(bytes.NewReader(original.Bytes())), a.ID, "small.png", provenance.Origin{Kind: "upload"})
	if err != nil {
		t.Fatal(err)
	}
	started := make(chan struct{})
	var first atomic.Bool
	files.display = func(ctx context.Context, input, output string) error {
		if first.CompareAndSwap(false, true) {
			close(started)
			<-ctx.Done()
			return ctx.Err()
		}
		return display(ctx, input, output)
	}
	makerCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	go files.makeDisplay(makerCtx, item, displaySuffix, false)
	<-started
	waiter := make(chan error)
	go func() { waiter <- files.makeDisplay(ctx, item, displaySuffix, true) }()
	cancel()
	if err := <-waiter; err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(files.derivedPath(item.Path, displaySuffix)); err != nil {
		t.Fatal(err)
	}
}
