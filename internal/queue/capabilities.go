package queue

import "github.com/maxexcloo/studio/internal/radiance"

const maxReferences = 4

// Capabilities is what a job request can set for a Radiance model, read from its model card.
// Radiance's card states no image limits (count, sizes, samplers, steps, guidance, negative
// prompts or LoRAs), so those are left out and Radiance checks them when the job runs.
type Capabilities struct {
	Kind       string   `json:"kind,omitempty"`
	References int      `json:"references,omitempty"`
	Samplers   []string `json:"samplers,omitempty"`
	Audio      bool     `json:"audio,omitempty"`
}

func ModelCapabilities(m radiance.Model) Capabilities {
	switch {
	case m.Capabilities.Image:
		c := Capabilities{Kind: "image"}
		if m.Capabilities.ImageEdit {
			c.References = maxReferences
		}
		return c
	case m.Capabilities.Video:
		// Radiance advertises a soundtrack schedule shift only for a model that makes sound.
		return Capabilities{Kind: "video", Samplers: m.Capabilities.VideoSamplers, Audio: m.Capabilities.VideoAudioShift != nil}
	}
	return Capabilities{}
}
