package queue

import (
	"encoding/json"
	"math"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
)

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

func (c Capabilities) settings() []string {
	keys := []string{"prompt", "negative_prompt", "size", "seed", "num_inference_steps", "guidance_scale"}
	switch {
	case c.Kind == "image":
		return append(keys, "n")
	case c.Kind == "video" && len(c.Samplers) > 0:
		return append(keys, "seconds", "sampler")
	case c.Kind == "video":
		return append(keys, "seconds")
	}
	return nil
}

// Describe names the settings this model's requests take, for a prompt writer.
func (c Capabilities) Describe() string {
	hints := map[string]string{
		"prompt": "text", "negative_prompt": "text", "size": `"WIDTHxHEIGHT"`, "seed": "integer",
		"num_inference_steps": "integer from 1 to 200", "guidance_scale": "number", "n": "number of images",
		"seconds": "video length in seconds", "sampler": "one of " + strings.Join(c.Samplers, ", "),
	}
	parts := []string{}
	for _, key := range c.settings() {
		parts = append(parts, key+" ("+hints[key]+")")
	}
	return strings.Join(parts, ", ")
}

// Patch keeps the settings this model's requests take, with values inside the bounds Radiance
// enforces for every model, and names the rest.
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
	var number float64
	isText := json.Unmarshal(raw, &text) == nil
	isNumber := json.Unmarshal(raw, &number) == nil
	whole := isNumber && number == math.Trunc(number)
	switch key {
	case "prompt":
		return isText && strings.TrimSpace(text) != "" && len(text) <= 16384
	case "negative_prompt":
		return isText && len(text) <= 16384
	case "size":
		width, height := radiance.Size(text)
		return isText && width > 0 && height > 0
	case "seed":
		return string(raw) == "null" || whole && number >= -1
	case "num_inference_steps":
		return whole && number >= 1 && number <= 200
	case "guidance_scale":
		return isNumber && number >= 0 && (number <= 30 || c.Kind == "video" && number <= 100)
	case "n":
		return whole && number >= 1
	case "seconds":
		return isNumber && number > 0
	case "sampler":
		return isText && slices.Contains(c.Samplers, text)
	}
	return false
}
