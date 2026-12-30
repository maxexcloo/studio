package media

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

const secret = "a red fox at home"

// cleaner is a gallery and what adds a file to it as an upload does.
func cleaner(t *testing.T) (*Files, func(name string, data []byte) items.Media) {
	t.Helper()
	dir := t.TempDir()
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	files, err := New(filepath.Join(dir, "studio"), db, events.New())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = files.Close() })
	files.thumbnail = func(_ context.Context, _, output string) error {
		return os.WriteFile(output, []byte("fixture thumb"), 0o600)
	}
	a, err := db.Accounts.Account(t.Context(), "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	return files, func(name string, data []byte) items.Media {
		t.Helper()
		item, err := files.Receive(t.Context(), io.NopCloser(bytes.NewReader(data)), a.ID, name, provenance.Origin{Kind: "upload"})
		if err != nil {
			t.Fatal(name, err)
		}
		return item
	}
}

// tagged makes a short file that holds secret in its tags, its streams' tags and, where the format
// has them, its chapters.
func tagged(t *testing.T, name string, args ...string) []byte {
	t.Helper()
	dir := t.TempDir()
	chapters, output := filepath.Join(dir, "chapters.txt"), filepath.Join(dir, name)
	if err := os.WriteFile(chapters, []byte(";FFMETADATA1\ncomment="+secret+"\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=500\ntitle="+secret+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	command := append([]string{"-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=64x48:r=8:d=1", "-f", "lavfi", "-i", "sine=d=1", "-i", chapters,
		"-map_metadata", "2", "-map_chapters", "2", "-metadata", "title=" + secret, "-metadata:s", "title=" + secret}, args...)
	if out, err := exec.CommandContext(t.Context(), "ffmpeg", append(command, output)...).CombinedOutput(); err != nil {
		t.Fatalf("%s: %v: %s", name, err, out)
	}
	data, err := os.ReadFile(output)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestCleanCopiesHoldNoMetadataAndStillPlay(t *testing.T) {
	t.Parallel()
	files, add := cleaner(t)
	picture, sound := []string{"-map", "0"}, []string{"-map", "1"}
	for name, args := range map[string][]string{
		"clip.mp4": {"-map", "0", "-map", "1"}, "clip.webm": {"-map", "0", "-map", "1", "-c:v", "libvpx-vp9"}, "loop.gif": picture,
		"song.mp3": sound, "song.flac": sound, "song.ogg": sound, "song.wav": sound, "song.m4a": sound, "song.aiff": sound,
		"still.avif": {"-map", "0", "-frames:v", "1", "-cpu-used", "8"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			data := tagged(t, name, args...)
			switch name {
			case "loop.gif":
				// ffmpeg writes no comment, which goes after the header and its colour table.
				at := 13 + 3<<(data[10]&7+1)
				data = append(data[:at:at], append([]byte("\x21\xfe"+string(rune(len(secret)))+secret+"\x00"), data[at:]...)...)
			case "still.avif":
				// A box readers skip, as ffmpeg writes no metadata here either.
				data = append(data, "\x00\x00\x00\x19free"+secret...)
			}
			if !bytes.Contains(data, []byte(secret)) {
				t.Fatalf("%s: the fixture holds no metadata", name)
			}
			item := add(name, data)
			file, mime, err := files.Clean(t.Context(), item)
			if err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			got, _ := io.ReadAll(file)
			if size, _ := file.Seek(0, io.SeekEnd); size != int64(len(got)) {
				t.Errorf("%s: size %d, read %d", name, size, len(got))
			}
			file.Close()
			if bytes.Contains(got, []byte(secret)) {
				t.Errorf("%s: the copy holds metadata", name)
			}
			if want := map[bool]string{true: "image/webp", false: item.MIME}[name == "still.avif"]; mime != want {
				t.Errorf("%s: copied as %s, want %s", name, mime, want)
			}
			path := filepath.Join(t.TempDir(), "copy")
			if err := os.WriteFile(path, got, 0o600); err != nil {
				t.Fatal(err)
			}
			if out, err := exec.CommandContext(t.Context(), "ffmpeg", "-nostdin", "-v", "error", "-xerror", "-i", path, "-f", "null", "-").CombinedOutput(); err != nil || len(out) > 0 {
				t.Errorf("%s: the copy doesn't play: %v %s", name, err, out)
			}
			probed, err := probeMedia(t.Context(), path)
			if err != nil || probed.sound != (item.Kind == "audio" || strings.HasPrefix(name, "clip")) || item.Kind != "audio" && probed.width != 64 {
				t.Errorf("%s: the copy lost something: %+v %v", name, probed, err)
			}
			if name == "clip.mp4" && bytes.Index(got, []byte("moov")) > bytes.Index(got, []byte("mdat")) {
				t.Error("the MP4 copy doesn't play from its first bytes")
			}
		})
	}
}

func TestCleanCopyIsMadeOnceRefusedWhenItFailsAndGoesWithItsOriginal(t *testing.T) {
	t.Parallel()
	files, add := cleaner(t)
	var made atomic.Int32
	files.clean = func(_ context.Context, _, input, output string) error {
		made.Add(1)
		if data, _ := os.ReadFile(input); bytes.Contains(data, []byte("broken")) {
			return errors.New("broken")
		}
		return os.WriteFile(output, []byte("clean"), 0o600)
	}
	item, broken := add("clip.webm", []byte("\x1a\x45\xdf\xa3 clip")), add("broken.webm", []byte("\x1a\x45\xdf\xa3 broken"))
	var wait sync.WaitGroup
	for range 8 {
		wait.Go(func() {
			file, _, err := files.Clean(t.Context(), item)
			if err != nil {
				t.Error(err)
				return
			}
			defer file.Close()
			if got, _ := io.ReadAll(file); string(got) != "clean" {
				t.Errorf("served %q", got)
			}
		})
	}
	wait.Wait()
	if n := made.Load(); n != 1 {
		t.Errorf("made %d copies, want one", n)
	}
	for range 2 {
		if _, _, err := files.Clean(t.Context(), broken); !errors.Is(err, ErrNoClean) {
			t.Errorf("a file whose copy fails answers %v", err)
		}
	}
	if n := made.Load(); n != 2 {
		t.Errorf("a refused file was tried %d times, want once", n-1)
	}
	if err := files.Delete(t.Context(), item.AccountID, item.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(files.derivedPath(item.Path, cleanSuffix)); !os.IsNotExist(err) {
		t.Errorf("delete kept the copy: %v", err)
	}
}
