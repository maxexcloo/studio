package capability

import "github.com/maxexcloo/studio/internal/radiance"

// UpscalesVideo says whether an upscaler also upscales clips: its card's video_upscale, else, on a
// card from before Radiance stated it, a clip limit over one frame.
func UpscalesVideo(model radiance.Model) bool {
	if v := model.Capabilities.VideoUpscale; v != nil {
		return *v
	}
	return model.Capabilities.UpscaleMaxFrames > 1
}
