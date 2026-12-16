package tools

import (
	"testing"

	"github.com/maxexcloo/studio/internal/queue"
)

func TestSizeForKeepsWithinTheCard(t *testing.T) {
	for _, c := range []struct {
		args        generateArgs
		defaultSize string
		card        queue.Capabilities
		want        string
	}{
		{generateArgs{Kind: "video", Aspect: "16:9", Resolution: "720p"}, "", queue.Capabilities{}, "1280x720"},
		// A card's pixel limit caps a video's named resolution, and its multiple divides each side.
		{generateArgs{Kind: "video", Resolution: "1080p"}, "", queue.Capabilities{MaxPixels: 1280 * 720, SizeMultiple: 64}, "1280x704"},
		// An image keeps its default size's shape at about a megapixel unless asked for detail.
		{generateArgs{Kind: "image"}, "1408x1408", queue.Capabilities{}, "1024x1024"},
		// Without a Library default, the card's own size gives the shape, and its canvas for detail.
		{generateArgs{Kind: "image"}, "", queue.Capabilities{DefaultSize: "1536x1024"}, "1248x832"},
		{generateArgs{Kind: "image", Detail: "high"}, "", queue.Capabilities{DefaultSize: "1536x1024"}, "1536x1024"},
		{generateArgs{Kind: "image"}, "1152x1728", queue.Capabilities{}, "832x1248"},
		{generateArgs{Kind: "image"}, "1728x1152", queue.Capabilities{}, "1248x832"},
		{generateArgs{Kind: "image", Detail: "high"}, "1728x1152", queue.Capabilities{}, "1728x1152"},
		{generateArgs{Kind: "image", Aspect: "16:9"}, "1408x1408", queue.Capabilities{}, "1360x768"},
		// A model whose card asks for more than a megapixel gets its least.
		{generateArgs{Kind: "image"}, "2048x2048", queue.Capabilities{MinPixels: 2048 * 2048}, "2048x2048"},
		{generateArgs{Kind: "image"}, "2048x1536", queue.Capabilities{MinPixels: 2048 * 2048, SizeMultiple: 64}, "2368x1792"},
	} {
		got, err := sizeFor(c.args, c.defaultSize, c.card)
		if err != nil || got != c.want {
			t.Errorf("sizeFor(%+v, %s, %+v) = %s, %v; want %s", c.args, c.defaultSize, c.card, got, err, c.want)
		}
	}
	if _, err := sizeFor(generateArgs{Kind: "image", Resolution: "4K"}, "", queue.Capabilities{}); err == nil {
		t.Error("an image resolution beyond the card's canvas was accepted")
	}
}
