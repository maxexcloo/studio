package site

import (
	"testing"
)

func TestThumbnailsComeFromCivitaisSmallRendition(t *testing.T) {
	t.Parallel()
	for raw, want := range map[string]string{
		"https://image.civitai.com/key/uuid/original=true/uuid.mp4": "https://image.civitai.com/key/uuid/anim=false,width=800,optimized=true/uuid.mp4",
		"https://image.civitai.com/key/uuid/width=450/uuid.jpeg":    "https://image.civitai.com/key/uuid/anim=false,width=800,optimized=true/uuid.jpeg",
		"https://image.civitai.com/key/uuid/uuid.jpeg":              "https://image.civitai.com/key/uuid/anim=false,width=800,optimized=true/uuid.jpeg",
	} {
		if got := rendition(raw); got != want {
			t.Errorf("rendition(%q) = %q, want %q", raw, got, want)
		}
	}
	if got := Thumbnail("https://image.civitai.com/key/uuid/uuid.jpeg"); got != "/api/plugins/civitai/thumb?edge=1280&src=https%3A%2F%2Fimage.civitai.com%2Fkey%2Fuuid%2Fuuid.jpeg" {
		t.Errorf("thumbnail = %q", got)
	}
	if got := Thumbnail("https://example.com/a.png"); got != "https://example.com/a.png" {
		t.Errorf("a picture elsewhere became %q", got)
	}
}
