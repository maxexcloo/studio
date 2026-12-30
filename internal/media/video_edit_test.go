package media

import (
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// A join plays every frame of clips of other shapes, frame rates and sound, in the order given, at
// the first clip's size and the fastest one's rate.
func TestJoinClipsKeepsEveryFrame(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	files, err := New(filepath.Join(dir, "studio"), db, events.New())
	if err != nil {
		t.Fatal(err)
	}
	defer files.Close()
	account, err := db.Accounts.Account(t.Context(), "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	clip := func(name string, args ...string) int64 {
		t.Helper()
		path := filepath.Join(dir, name)
		if out, err := exec.Command("ffmpeg", append(append([]string{"-v", "error", "-f", "lavfi", "-i"}, args...), "-pix_fmt", "yuv420p", path)...).CombinedOutput(); err != nil {
			t.Fatalf("%v: %s", err, out)
		}
		file, err := os.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		item, err := files.Receive(t.Context(), file, account.ID, name, provenance.Origin{Kind: "upload"})
		if err != nil {
			t.Fatal(err)
		}
		return item.ID
	}
	red := clip("red.mp4", "color=red:s=64x36:r=8:d=1", "-f", "lavfi", "-i", "sine=d=0.6", "-c:a", "aac")
	blue := clip("blue.mp4", "color=blue:s=36x64:r=24:d=0.5")
	lime := clip("lime.mp4", "color=lime:s=64x36:r=30000/1001:d=1.001")
	ids := []int64{red, lime, blue, red}
	joined, err := files.JoinClips(t.Context(), account.ID, ids, provenance.Origin{Kind: "chat", Ref: "c"})
	if err != nil {
		t.Fatal(err)
	}
	var sources []int64
	for _, ref := range joined.Settings.References {
		sources = append(sources, ref.ID)
	}
	if joined.Width != 64 || joined.Height != 36 || joined.Origin != "chat" || joined.ParentID != nil || !slices.Equal(sources, ids) {
		t.Fatalf("the joined video: %+v", joined)
	}
	// The centre of every frame, as one RGB pixel.
	pixels, err := exec.Command("ffmpeg", "-v", "error", "-i", files.original(joined), "-vf", "crop=2:2,scale=1:1", "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb24", "-").Output()
	if err != nil {
		t.Fatal(err)
	}
	var seen strings.Builder
	for frame := range slices.Chunk(pixels, 3) {
		seen.WriteByte("RGB"[slices.Index(frame, slices.Max(frame))])
	}
	if want := strings.Repeat("R", 30) + strings.Repeat("G", 30) + strings.Repeat("B", 15) + strings.Repeat("R", 30); seen.String() != want {
		t.Fatalf("the frames are %s, want %s", seen.String(), want)
	}
	info, err := probeMedia(t.Context(), files.original(joined))
	if err != nil || !info.sound || info.duration < 3.49 || info.duration > 3.52 {
		t.Fatalf("the file: %+v %v", info, err)
	}
	if _, err := files.JoinClips(t.Context(), account.ID, ids[:1], provenance.Origin{}); err == nil {
		t.Fatal("one clip was joined")
	}
}
