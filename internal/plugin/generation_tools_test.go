package plugin

import (
	"testing"

	"github.com/maxexcloo/studio/internal/queue"
)

func TestSizeForKeepsWithinTheCard(t *testing.T) {
	s := Services{}
	for _, c := range []struct {
		args generateArgs
		card queue.Capabilities
		want string
	}{
		{generateArgs{Kind: "video", Aspect: "16:9", Resolution: "720p"}, queue.Capabilities{}, "1280x720"},
		// A card's pixel limit caps a video's named resolution, and its multiple divides each side.
		{generateArgs{Kind: "video", Resolution: "1080p"}, queue.Capabilities{MaxPixels: 1280 * 720, SizeMultiple: 64}, "1280x704"},
	} {
		got, err := s.sizeFor(t.Context(), c.args, "model", c.card)
		if err != nil || got != c.want {
			t.Errorf("sizeFor(%+v, %+v) = %s, %v; want %s", c.args, c.card, got, err, c.want)
		}
	}
	if _, err := s.sizeFor(t.Context(), generateArgs{Kind: "image", Resolution: "4K"}, "model", queue.Capabilities{}); err == nil {
		t.Error("an image resolution beyond the card's canvas was accepted")
	}
}
