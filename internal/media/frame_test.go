package media

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// A frame read from a clip has the clip's own colours, whichever its values stand for: Radiance writes
// BT.709, and what continues a clip starts from its last frame. That frame is the very last one. Its poster,
// which the clip takes the place of as it plays, has the colours of its first.
func TestAFrameKeepsItsClipsColours(t *testing.T) {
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
	for matrix, tags := range map[string][]string{"bt601": nil, "bt709": {"-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"}} {
		// Its last frame alone is this red; those before it are blue.
		path := filepath.Join(dir, matrix+".mp4")
		args := append([]string{"-v", "error", "-f", "lavfi", "-i", "color=0x2040C0:s=64x64:r=8:d=0.875", "-f", "lavfi", "-i", "color=0xC04020:s=64x64:r=8:d=0.125",
			"-filter_complex", "[0][1]concat,scale=out_color_matrix=" + matrix + ",format=yuv420p", "-c:v", "libx264", "-crf", "5"}, tags...)
		if out, err := exec.Command("ffmpeg", append(args, path)...).CombinedOutput(); err != nil {
			t.Fatalf("%v: %s", err, out)
		}
		file, err := os.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		clip, err := files.Receive(t.Context(), file, account.ID, matrix+".mp4", provenance.Origin{Kind: "upload"})
		if err != nil {
			t.Fatal(err)
		}
		poster := filepath.Join(dir, matrix+".webp")
		if err := thumbnail(t.Context(), path, poster); err != nil {
			t.Fatal(err)
		}
		shown, err := os.ReadFile(poster)
		if err != nil {
			t.Fatal(err)
		}
		frames := map[string][]byte{"poster": shown}
		for name, lossless := range map[string]bool{"lossless": true, "lossy": false} {
			if frames[name], err = files.frame(t.Context(), clip, -1, lossless); err != nil {
				t.Fatal(err)
			}
		}
		for name, frame := range frames {
			colour := []int{0xC0, 0x40, 0x20}
			if name == "poster" {
				colour = []int{0x20, 0x40, 0xC0}
			}
			show := exec.Command("ffmpeg", "-v", "error", "-i", "pipe:0", "-vf", "crop=2:2,scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1")
			show.Stdin = bytes.NewReader(frame)
			got, err := show.Output()
			if err != nil || len(got) != 3 {
				t.Fatalf("%v: %v", got, err)
			}
			for i, want := range colour {
				if off := int(got[i]) - want; off < -6 || off > 6 {
					t.Errorf("%s, %s: the frame is %v, want about %v", matrix, name, got, colour)
					break
				}
			}
		}
	}
}
