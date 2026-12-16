package tools

import (
	"testing"

	"github.com/maxexcloo/studio/internal/queue"
)

func TestSizeForKeepsWithinTheCard(t *testing.T) {
	for _, c := range []struct {
		args generateArgs
		card queue.Capabilities
		want string
	}{
		{generateArgs{Kind: "video", Aspect: "16:9", Resolution: "720p"}, queue.Capabilities{}, "1280x720"},
		// A card's pixel limit caps a video's named resolution, and its multiple divides each side.
		{generateArgs{Kind: "video", Resolution: "1080p"}, queue.Capabilities{MaxPixels: 1280 * 720, SizeMultiple: 64}, "1280x704"},
		// An image keeps its default size's shape at about a megapixel unless asked for detail.
		{generateArgs{Kind: "image"}, queue.Capabilities{DefaultSize: "1408x1408"}, "1024x1024"},
		{generateArgs{Kind: "image"}, queue.Capabilities{DefaultSize: "1152x1728"}, "832x1248"},
		{generateArgs{Kind: "image"}, queue.Capabilities{DefaultSize: "1728x1152"}, "1248x832"},
		{generateArgs{Kind: "image", Detail: "high"}, queue.Capabilities{DefaultSize: "1728x1152"}, "1728x1152"},
		{generateArgs{Kind: "image", Aspect: "16:9"}, queue.Capabilities{DefaultSize: "1408x1408"}, "1360x768"},
		// A model whose card asks for more than a megapixel gets its least.
		{generateArgs{Kind: "image"}, queue.Capabilities{DefaultSize: "2048x2048", MinPixels: 2048 * 2048}, "2048x2048"},
		{generateArgs{Kind: "image"}, queue.Capabilities{DefaultSize: "2048x1536", MinPixels: 2048 * 2048, SizeMultiple: 64}, "2368x1792"},
	} {
		got, err := sizeFor(c.args, c.card)
		if err != nil || got != c.want {
			t.Errorf("sizeFor(%+v, %+v) = %s, %v; want %s", c.args, c.card, got, err, c.want)
		}
	}
	if _, err := sizeFor(generateArgs{Kind: "image", Resolution: "4K"}, queue.Capabilities{}); err == nil {
		t.Error("an image resolution beyond the card's canvas was accepted")
	}
}
