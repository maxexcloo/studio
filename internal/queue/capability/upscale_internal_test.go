package capability

import (
	"encoding/json"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
)

// A card's video_upscale decides; a card from before Radiance stated it keeps the clip-limit rule.
func TestUpscalesVideoFollowsTheCard(t *testing.T) {
	t.Parallel()
	for card, want := range map[string]bool{
		`{"image_upscale":true,"video_upscale":true,"upscale_max_frames":8}`:  true,
		`{"image_upscale":true,"video_upscale":false,"upscale_max_frames":8}`: false,
		`{"image_upscale":true,"upscale_max_frames":8}`:                       true,
		`{"image_upscale":true,"upscale_max_frames":1}`:                       false,
	} {
		var m radiance.Model
		if err := json.Unmarshal([]byte(`{"capabilities":`+card+`}`), &m); err != nil {
			t.Fatal(err)
		}
		if got := UpscalesVideo(m); got != want {
			t.Errorf("%s upscales videos: %v", card, got)
		}
	}
}
