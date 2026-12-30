package media

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// A JPEG whose metadata outgrows Upload's sniffing buffer still gets its real size.
func TestReceiveMeasuresJPEGWithLargeMetadata(t *testing.T) {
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
		return os.WriteFile(output, []byte("thumb"), 0o600)
	}
	account, err := db.Accounts.Account(ctx, "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	var plain bytes.Buffer
	if err := jpeg.Encode(&plain, image.NewRGBA(image.Rect(0, 0, 7, 5)), nil); err != nil {
		t.Fatal(err)
	}
	// Two 64 KB APP1 segments (as camera and editor metadata can be) push the frame header past the sniffing buffer.
	raw := append([]byte{}, plain.Bytes()[:2]...)
	for range 2 {
		raw = append(raw, 0xff, 0xe1, 0xff, 0xff)
		raw = append(raw, make([]byte, 0xffff-2)...)
	}
	raw = append(raw, plain.Bytes()[2:]...)
	if _, _, err := image.DecodeConfig(bytes.NewReader(raw[:65536])); err == nil {
		t.Fatal("fixture should defeat the sniffing buffer")
	}

	item, err := files.Receive(ctx, io.NopCloser(bytes.NewReader(raw)), account.ID, "big.png", provenance.Origin{})
	if err != nil {
		t.Fatal(err)
	}
	if item.Width != 7 || item.Height != 5 {
		t.Fatalf("size = %d×%d, want 7×5", item.Width, item.Height)
	}
	again, err := files.Receive(ctx, io.NopCloser(bytes.NewReader(raw)), account.ID, "big.png", provenance.Origin{})
	if err != nil || again.ID != item.ID {
		t.Fatalf("the same upload again = %d, %v; want item %d", again.ID, err, item.ID)
	}
}

// Media arriving without a length still stops at the limit rather than importing cut short.
func TestFetchedMediaStopsAtTheLimit(t *testing.T) {
	t.Parallel()
	if _, err := io.ReadAll(&limited{bytes.NewReader(make([]byte, 10)), 10}); err != nil {
		t.Fatal(err)
	}
	if _, err := io.ReadAll(&limited{bytes.NewReader(make([]byte, 11)), 10}); err != errTooLarge {
		t.Fatalf("read past the limit answered %v", err)
	}
}

func TestUploadAndFileNameRejectUnsafeNames(t *testing.T) {
	t.Parallel()
	var sample bytes.Buffer
	if err := png.Encode(&sample, image.NewRGBA(image.Rect(0, 0, 1, 1))); err != nil {
		t.Fatal(err)
	}
	for _, unsafe := range []string{"..", "foo/..", `foo\..`, ".", "/", " .. "} {
		in, err := Upload(io.NopCloser(bytes.NewReader(sample.Bytes())), 1, unsafe, provenance.Origin{})
		if err != nil {
			t.Fatalf("Upload(%q) error = %v", unsafe, err)
		}
		in.Body.Close()
		if in.Record.Title != "" || len(in.Record.SourceMetadata) != 0 {
			t.Fatalf("Upload(%q) kept title=%q metadata=%s", unsafe, in.Record.Title, in.Record.SourceMetadata)
		}
	}

	for _, raw := range []string{"..", ".", " .. ", "a/b.png", `a\b.png`, "../x.png"} {
		meta, _ := json.Marshal(map[string]string{"fileName": raw})
		item := items.Media{ID: 42, MIME: "image/png", SourceMetadata: meta}
		if got := FileName(item); got != "studio-42.png" {
			t.Fatalf("FileName(%q) = %q, want studio-42.png", raw, got)
		}
		if got := entryName(map[string]bool{}, item); got != "studio-42.png" {
			t.Fatalf("entryName(%q) = %q, want studio-42.png", raw, got)
		}
	}
	safeMeta, _ := json.Marshal(map[string]string{"fileName": "photo.png"})
	if got := FileName(items.Media{ID: 42, MIME: "image/png", SourceMetadata: safeMeta}); got != "photo.png" {
		t.Fatalf("FileName(photo.png) = %q, want photo.png", got)
	}
}
