package media

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestPNGTurnsAPhotoUprightAndShrinksIt(t *testing.T) {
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
	a, err := db.Account(ctx, "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	var photo bytes.Buffer
	if err := jpeg.Encode(&photo, image.NewRGBA(image.Rect(0, 0, 64, 32)), nil); err != nil {
		t.Fatal(err)
	}
	// An EXIF segment saying the camera was turned: orientation 6, a quarter turn clockwise.
	tiff := []byte("MM\x00\x2a\x00\x00\x00\x08\x00\x01\x01\x12\x00\x03\x00\x00\x00\x01\x00\x06\x00\x00\x00\x00\x00\x00")
	exif := append([]byte("Exif\x00\x00"), tiff...)
	segment := append([]byte{0xff, 0xe1}, binary.BigEndian.AppendUint16(nil, uint16(len(exif)+2))...)
	turned := append(append(append([]byte{}, photo.Bytes()[:2]...), append(segment, exif...)...), photo.Bytes()[2:]...)
	item, err := files.Receive(ctx, io.NopCloser(bytes.NewReader(turned)), a.ID, "turned.jpg", store.Origin{Kind: "upload"})
	if err != nil {
		t.Fatal(err)
	}
	data, err := files.PNG(ctx, item, 512)
	if err != nil {
		t.Fatal(err)
	}
	size, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || size.Width != 16 || size.Height != 32 {
		t.Fatalf("got %dx%d (%v), want the upright photo at 16x32", size.Width, size.Height, err)
	}
}
