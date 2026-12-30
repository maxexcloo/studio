package library

import (
	"bytes"
	"encoding/json"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/models"
)

func (l library) scope(kind string, account accounts.Account) (int64, bool) {
	switch kind {
	case records.ModelKind, "styles", "guides":
		return 0, true
	case "loras":
		return 0, account.Access.Features["loras"]
	default:
		return 0, false
	}
}

func validate(e *records.Entry) error {
	e.Name = strings.TrimSpace(e.Name)
	var object map[string]json.RawMessage
	if e.ID == "" || len(e.ID) > records.MaxEntryID || e.Version < 0 || e.Name == "" || len(e.Name) > records.MaxEntryName ||
		len(e.Description) > records.MaxEntryDescription || json.Unmarshal(e.Data, &object) != nil || object == nil {
		return records.ErrInvalid
	}
	switch e.Kind {
	case records.ModelKind:
		var settings modelData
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
	case "styles":
		var style struct {
			Kind              string
			Modifier, Dynamic bool
			Group             TemplateGroup
			Pick, Open, Fresh bool
			Needs             Need
			Opposes, Aspect   string
			Speech            Speech
		}
		if json.Unmarshal(e.Data, &style) != nil {
			return records.ErrInvalid
		}
		groups, grouped := folders[style.Kind]
		switch {
		case style.Group != "" && !slices.Contains(groups, style.Group), grouped && style.Group == "" && !style.Modifier && !e.Uncensored && !style.Open:
			return errFolder
		case style.Needs != "" && !slices.Contains(style.Needs.Choices(), style.Needs):
			return plugin.InputError("Needs is cuts or sound")
		case style.Speech != "" && !slices.Contains(style.Speech.Choices(), style.Speech):
			return plugin.InputError("Speech is open, talk, silent or asked")
		case len(style.Opposes) > records.MaxEntryID || style.Opposes != "" && style.Opposes == e.ID:
			return plugin.InputError("A modifier opposes another modifier, by its ID")
		case style.Pick && (style.Group == "" || style.Modifier):
			return plugin.InputError("Only a template in a folder can pick from it")
		}
		if _, ok := capability.Ratio(style.Aspect); style.Aspect != "" && !ok {
			return plugin.InputError("Give the shape as width:height, such as 9:16")
		}
	case "guides":
		var says models.GuidePrompting
		if json.Unmarshal(e.Data, &says) != nil {
			return records.ErrInvalid
		}
		if !says.Format.Known() {
			return plugin.InputError("A guide's prompt format is prose or sections")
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
	var takes radiance.CloudTakes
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
