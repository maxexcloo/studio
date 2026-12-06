package queue

import (
	"encoding/json"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
)

// Capabilities is what a job request can set for a Radiance model, read from its model card.
// The card states no result count, steps, guidance or video length, so those are left out and
// Radiance checks them when the job runs.
type Capabilities struct {
	// Kind is image, video, chat, embedding (rerankers included) or unknown, for a model whose card
	// Studio has never seen and no Library model names.
	Kind string `json:"kind"`
	// References is how many pictures a request takes; for an image model, only once its card says.
	References   int      `json:"references,omitempty"`
	PromptTokens int      `json:"promptTokens,omitempty"`
	Samplers     []string `json:"samplers,omitempty"`
	Audio        bool     `json:"audio,omitempty"`
	// Inpaint is an image model whose edits take a mask.
	Inpaint bool `json:"inpaint,omitempty"`
	// MaxPixels caps an image's width × height and SizeMultiple divides each side, once the
	// card says.
	MaxPixels    int `json:"maxPixels,omitempty"`
	SizeMultiple int `json:"sizeMultiple,omitempty"`
	// LoRAs is a generation model of a Library family, whose LoRAs Studio matches by family.
	LoRAs bool `json:"loras,omitempty"`
}

func ModelCapabilities(m radiance.Model) Capabilities {
	switch {
	case m.Capabilities.Image:
		c := m.Capabilities
		return Capabilities{Kind: "image", References: c.ImageMaxRefs, Inpaint: inpaints(m),
			MaxPixels: c.ImageMaxPixels, SizeMultiple: c.ImageSizeMultiple, LoRAs: m.Family != ""}
	case m.Capabilities.Video:
		// References is the composer's one first frame: a keyframe, or input_reference for a model
		// whose card says it starts from a picture. Radiance advertises a soundtrack schedule shift
		// only for a model that makes sound.
		references := 0
		if cond := m.Capabilities.VideoImageCond; videoInputsOf(m).keyframes || cond != nil && *cond {
			references = 1
		}
		return Capabilities{Kind: "video", References: references, PromptTokens: m.Capabilities.VideoMaxText,
			Samplers: m.Capabilities.VideoSamplers, Audio: m.Capabilities.VideoAudioShift != nil, LoRAs: m.Family != ""}
	case m.Capabilities.Chat:
		return Capabilities{Kind: "chat"}
	case m.Capabilities.Embedding || m.Capabilities.Rerank:
		return Capabilities{Kind: "embedding"}
	}
	return Capabilities{Kind: "unknown"}
}

// Generates reports whether the model makes media from a job request.
func (c Capabilities) Generates() bool { return c.Kind == "image" || c.Kind == "video" }

func (c Capabilities) settings() []string {
	switch {
	case c.Kind == "video" && len(c.Samplers) > 0:
		return []string{"prompt", "negative_prompt", "seed", "sampler"}
	case c.Generates():
		return []string{"prompt", "negative_prompt", "seed"}
	}
	return nil
}

// Describe names the settings this model's requests take, for a prompt writer.
func (c Capabilities) Describe() string {
	text := "text"
	if c.PromptTokens > 0 {
		text = "text of at most " + strconv.Itoa(c.PromptTokens) + " tokens"
	}
	hints := map[string]string{
		"prompt": text, "negative_prompt": text, "seed": "integer, -1 for random",
		"sampler": "one of " + strings.Join(c.Samplers, ", "),
	}
	parts := []string{}
	for _, key := range c.settings() {
		parts = append(parts, key+" ("+hints[key]+")")
	}
	return strings.Join(parts, ", ")
}

// Patch keeps the settings this model's requests take, with values of the right type, and names
// the rest. Radiance checks prompt length in tokens when the job runs.
func (c Capabilities) Patch(settings map[string]json.RawMessage) (map[string]json.RawMessage, []string) {
	valid, ignored := map[string]json.RawMessage{}, []string{}
	for key, value := range settings {
		if slices.Contains(c.settings(), key) && c.accepts(key, value) {
			valid[key] = value
		} else {
			ignored = append(ignored, key)
		}
	}
	slices.Sort(ignored)
	return valid, ignored
}

func (c Capabilities) accepts(key string, raw json.RawMessage) bool {
	var text string
	isText := json.Unmarshal(raw, &text) == nil && string(raw) != "null"
	switch key {
	case "prompt":
		return isText && strings.TrimSpace(text) != "" && len(text) <= 16384
	case "negative_prompt":
		return isText && len(text) <= 16384
	case "seed":
		// Only a bare JSON integer parses, never a fraction, exponent, string or null.
		seed, err := strconv.ParseInt(string(raw), 10, 64)
		return err == nil && seed >= -1
	case "sampler":
		return isText && slices.Contains(c.Samplers, text)
	}
	return false
}
