package startervoices

import (
	"io"
	"net/http"
	"testing"
)

// Each starter has its clip, and every clip its starter.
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
	}
}
