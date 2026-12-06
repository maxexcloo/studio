package media

import (
	"bytes"
	"context"
	"encoding/binary"
	"image"
	"image/png"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/store"
)

func TestDisplayCopy(t *testing.T) {
	if exec.Command("ffmpeg", "-version").Run() != nil {
		t.Skip("needs ffmpeg")
	}
	ctx := t.Context()
	dir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	files, err := New(filepath.Join(dir, "studio"), db, events.New())
	if err != nil {
		t.Fatal(err)
	}
	made := 0
	files.display = func(ctx context.Context, input, output string) error {
		made++
		return display(ctx, input, output)
	}
	a, err := db.Account(ctx, "local", "Studio")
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
	item, err := files.Receive(ctx, io.NopCloser(bytes.NewReader(original.Bytes())), a.ID, "large.png", "upload")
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

	if err := files.Trash(ctx, a.ID, item.ID); err != nil {
		t.Fatal(err)
	}
	if err := files.Purge(ctx, a.ID, item.ID, time.Now().Add(time.Hour).UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(files.derivedPath(item.Path, displaySuffix)); !os.IsNotExist(err) {
		t.Fatalf("purge kept the display copy: %v", err)
	}
}
