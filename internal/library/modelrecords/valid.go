package modelrecords

import (
	"bytes"
	"encoding/json"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
)

// Valid checks what a model's record says, for one about to be saved.
func Valid(e *records.Entry) error {
	var object map[string]json.RawMessage
	if json.Unmarshal(e.Data, &object) != nil {
		return records.ErrInvalid
	}
	var settings Data
	if json.Unmarshal(e.Data, &settings) != nil || !validModelKind(settings.Kind) ||
		settings.Speed != "" && !slices.Contains(capability.Speeds, settings.Speed) ||
		len(settings.UncensoredVersion) > records.MaxEntryID || strings.TrimSpace(settings.UncensoredVersion) != settings.UncensoredVersion || settings.UncensoredVersion == e.ID && e.ID != "" {
		return records.ErrInvalid
	}
	if err := validCloud(object["cloud"]); err != nil {
		return err
	}
	for key := range settings.Defaults {
		if !validModelDefault(settings.Kind, key) {
			return records.ErrInvalid
		}
	}
	return nil
}

// validCloud checks what a cloud model's record says the model takes, over what Studio knows of it.
func validCloud(says json.RawMessage) error {
	if says == nil {
		return nil
	}
	decoder := json.NewDecoder(bytes.NewReader(says))
	decoder.DisallowUnknownFields()
	var takes modelnames.CloudTakes
	if err := decoder.Decode(&takes); err != nil {
		return plugin.InputError("A model's cloud settings are edit, references, startFrame, endFrame, audio, length, aspects, qualities, resolutions and endResolutions")
	}
	badShape := slices.ContainsFunc(takes.Aspects, func(a string) bool { _, ok := capability.Ratio(a); return !ok })
	l := takes.Length
	if badShape || takes.References < 0 || takes.References > 16 || l != nil && (l.MinFrames < 1 || l.MaxFrames < l.MinFrames || l.FrameStep < 1 || l.FPS <= 0) {
		return plugin.InputError("Check the cloud settings: shapes are width:height, at most 16 references, and a length runs from its fewest frames to its most")
	}
	return nil
}

func validModelKind(kind string) bool {
	return kind == "image" || kind == "video" || kind == "audio" || kind == "chat"
}

func validModelDefault(kind, key string) bool {
	switch kind {
	case "image":
		switch key {
		case "size", "num_inference_steps", "negative_prompt", "seed", "guidance_scale", "true_cfg_scale", "sampler", "scheduler", "output_format", "quality", "background", "rebalance":
			return true
		}
	case "video":
		switch key {
		case "size", "num_inference_steps", "negative_prompt", "seed", "seconds", "guidance_scale", "true_cfg_scale", "sampler", "scheduler", "quality", "rebalance", "latent_upscale", "upscale_refine_steps":
			return true
		}
	case "audio":
		switch key {
		case "seconds", "voice", "instructions", "seed":
			return true
		}
	}
	return false
}
