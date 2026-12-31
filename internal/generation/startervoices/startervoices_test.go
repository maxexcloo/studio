package startervoices

import (
	"io"
	"net/http"
	"testing"
)

// Each starter has its clip, and every clip its starter, short enough for every model that clones.
func TestEachStarterHasItsClip(t *testing.T) {
	t.Parallel()
	files, err := clips.ReadDir("clips")
	if err != nil || len(files) != len(All) {
		t.Fatalf("%d clips for %d starters, %v", len(files), len(All), err)
	}
	for _, v := range All {
		body, from := v.Open()
		clip, err := io.ReadAll(body)
		if err != nil || http.DetectContentType(clip) != "audio/mpeg" || from.Ref == "" {
			t.Errorf("%s: %d bytes from %q, %v", v.Name, len(clip), from.Ref, err)
		}
		// Every clip is 80 kbit/s throughout, so its size is its length.
		if seconds := float64(len(clip)) * 8 / 80_000; seconds < 6 || seconds > 9 {
			t.Errorf("%s runs %.1f seconds, want 6 to 9", v.Name, seconds)
		}
	}
}
