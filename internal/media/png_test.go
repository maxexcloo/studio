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
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestATurnedPhotoIsStoredAndReadUpright(t *testing.T) {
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
	var photo bytes.Buffer
	if err := jpeg.Encode(&photo, image.NewRGBA(image.Rect(0, 0, 64, 32)), nil); err != nil {
		t.Fatal(err)
	}
	// receive uploads the photo with an EXIF segment saying how the camera was turned.
	receive := func(orientation byte) items.Media {
		t.Helper()
		tiff := append([]byte("MM\x00\x2a\x00\x00\x00\x08\x00\x01\x01\x12\x00\x03\x00\x00\x00\x01\x00"), orientation, 0, 0, 0, 0, 0, 0)
		exif := append([]byte("Exif\x00\x00"), tiff...)
		segment := append([]byte{0xff, 0xe1}, binary.BigEndian.AppendUint16(nil, uint16(len(exif)+2))...)
		turned := append(append(append([]byte{}, photo.Bytes()[:2]...), append(segment, exif...)...), photo.Bytes()[2:]...)
		item, err := files.Receive(ctx, io.NopCloser(bytes.NewReader(turned)), a.ID, "turned.jpg", provenance.Origin{Kind: "upload"})
		if err != nil {
			t.Fatal(err)
		}
		return item
	}
	// Each is stored at the size it is seen at, its thumbnail's, and measured the same when it has none.
	sizes := map[int64][2]int{}
	for orientation, want := range map[byte][2]int{1: {64, 32}, 3: {64, 32}, 6: {32, 64}, 8: {32, 64}} {
		item := receive(orientation)
		sizes[item.ID] = want
		thumb, err := probeMedia(ctx, files.thumbPath(item.Path))
		if err != nil || [2]int{item.Width, item.Height} != want || [2]int{thumb.width, thumb.height} != want {
			t.Fatalf("orientation %d is stored as %dx%d with a %dx%d thumbnail (%v), want %v", orientation, item.Width, item.Height, thumb.width, thumb.height, err, want)
		}
	}
	unsized := map[int64][2]int{}
	for id := range sizes {
		unsized[id] = [2]int{}
	}
	if err := db.Items.SetMediaDimensions(ctx, unsized); err != nil {
		t.Fatal(err)
	}
	files.MeasureDimensions(ctx)
	for id, want := range sizes {
		if item, err := db.Items.Media(ctx, a.ID, id); err != nil || [2]int{item.Width, item.Height} != want {
			t.Fatalf("item %d is measured as %dx%d (%v), want %v", id, item.Width, item.Height, err, want)
		}
	}
	item := receive(6)
	data, err := files.PNG(ctx, item, 512)
	if err != nil {
		t.Fatal(err)
	}
	size, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || size.Width != 16 || size.Height != 32 {
		t.Fatalf("got %dx%d (%v), want the upright photo at 16x32", size.Width, size.Height, err)
	}
}
