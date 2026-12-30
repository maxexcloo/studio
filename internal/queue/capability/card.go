// Package capability reads from a model's Radiance card what a request to it can set: its sizes, clip
// lengths, references, steps, guidance and speed.
package capability

import (
	"cmp"
	"encoding/json"
	"slices"

	"github.com/maxexcloo/studio/internal/radiance"
)

// Set is what a job request can set for a Radiance model, read from its model card.
type Set struct {
	// Kind is image, video, audio, chat, embedding (rerankers included), upscale, mask, other or
	// unknown, for a model whose card lists no capabilities until Radiance first opens it.
	Kind string `json:"kind"`
	// Speed is a Radiance image or video model's class, one of Speeds: its Library record's, else its
	// card's, else what its step count suggests. Everything that shows, picks or filters by class
	// reads it here; a cloud model has none.
	Speed string `json:"speed,omitempty"`
	// References is how many pictures a request takes: an edit model's card limit, else
	// MaxReferences; a video model's one start picture.
	References   int      `json:"references,omitempty"`
	PromptTokens int      `json:"promptTokens,omitempty"`
	Samplers     []string `json:"samplers,omitempty"`
	Schedulers   []string `json:"schedulers,omitempty"`
	Audio        bool     `json:"audio,omitempty"`
	// Cuts is a video model that holds its people and place across a cut within a clip, as its
	// Library guide says (models.Prompting).
	Cuts bool `json:"cuts,omitempty"`
	// Edit is an image model that edits pictures, and Inpaint one whose edits take a mask, as its
	// card says.
	Edit    bool `json:"edit,omitempty"`
	Inpaint bool `json:"inpaint,omitempty"`
	// Strength is an edit model that starts from its first picture at a chosen strength, and
	// Feather an inpaint model that softens its mask's edge.
	Strength bool `json:"strength,omitempty"`
	Feather  bool `json:"feather,omitempty"`
	// MaxPixels bounds an image's width × height and SizeMultiple divides each side, once the card
	// says; MinPixels is the fewest it draws well at, where the fleet file states one.
	MaxPixels    int `json:"maxPixels,omitempty"`
	MinPixels    int `json:"minPixels,omitempty"`
	SizeMultiple int `json:"sizeMultiple,omitempty"`
	// DefaultSize is the "WxH" an image or video model makes when a request names none, once the
	// card says.
	DefaultSize string `json:"defaultSize,omitempty"`
	// Batch is how many images one request makes, once the card says; Studio splits a larger
	// count across requests.
	Batch int `json:"batch,omitempty"`
	// LoRAs is a generation model that offers LoRAs, as takesLoRAs decides.
	LoRAs bool `json:"loras,omitempty"`
	// Negative is a model that applies a negative prompt; unknown reads as false, so a negative
	// prompt is offered only where it works.
	Negative bool `json:"negative,omitempty"`
	// Transparent is an image model that makes a transparent background, once its card says.
	Transparent bool `json:"transparent,omitempty"`
	// Guidance is the guidance Radiance uses when a request sends none, 0 for an unguided model or
	// one whose card doesn't say. FixedSteps is the only step count a distilled model takes, else
	// DefaultSteps the count Radiance uses when a request sends none and MaxSteps (video only) its
	// most. StepRange and GuidanceRange are the [low, high] the card recommends.
	Guidance      float64   `json:"guidance,omitempty"`
	FixedSteps    int       `json:"fixedSteps,omitempty"`
	DefaultSteps  int       `json:"defaultSteps,omitempty"`
	MaxSteps      int       `json:"maxSteps,omitempty"`
	StepRange     []float64 `json:"stepRange,omitempty"`
	GuidanceRange []float64 `json:"guidanceRange,omitempty"`
	// Rebalance is the values an image model's rebalance takes, booleans and preset names.
	Rebalance []any `json:"rebalance,omitempty"`
	// LatentUpscale is the largest factor a video model's latent upscaler takes, and RefineSteps the
	// steps it runs after one when a request sends none; 0 without an upscaler.
	LatentUpscale float64 `json:"latentUpscale,omitempty"`
	RefineSteps   int     `json:"refineSteps,omitempty"`
	// LoRARank is the combined rank a LoRA stack keeps whole, once the card says.
	LoRARank int `json:"loraRank,omitempty"`
	// DefaultLoRAs are the LoRAs the card adds to every request, which take up part of that rank.
	DefaultLoRAs []string `json:"defaultLoras,omitempty"`
	// Length is the clip lengths a video model makes, once its card says.
	Length *VideoLength `json:"length,omitempty"`
	// StartFrame and EndFrame say whether a video model starts from a picture and ends on one;
	// KeyframesWithRefs says whether those frames can be sent alongside reference media;
	// VideoReferences, VideoClips and VideoSounds are how many reference pictures, clips and
	// sounds it takes; Song says whether it takes a song as its soundtrack.
	StartFrame        bool `json:"startFrame,omitempty"`
	EndFrame          bool `json:"endFrame,omitempty"`
	KeyframesWithRefs bool `json:"keyframesWithRefs,omitempty"`
	VideoReferences   int  `json:"videoReferences,omitempty"`
	VideoClips        int  `json:"videoClips,omitempty"`
	VideoSounds       int  `json:"videoSounds,omitempty"`
	Song              bool `json:"song,omitempty"`
	// Vision is a chat model that reads images.
	Vision bool `json:"vision,omitempty"`
	// AudioKind is an audio model's speech or music; MaxSeconds its longest clip, 0 where it ends
	// the clip itself. Instructions and InstructionsRequired say whether it takes or needs them,
	// Voice whether a voice may name one of its own, BuiltInVoices those it lists, VoiceFree whether
	// it takes any name and VoiceLibrary whether it lists the library's. AudioReferences is how many
	// clips it clones a voice from.
	AudioKind            string   `json:"audioKind,omitempty"`
	MaxSeconds           float64  `json:"maxSeconds,omitempty"`
	Instructions         bool     `json:"instructions,omitempty"`
	InstructionsRequired bool     `json:"instructionsRequired,omitempty"`
	Voice                bool     `json:"voice,omitempty"`
	BuiltInVoices        []string `json:"builtInVoices,omitempty"`
	VoiceFree            bool     `json:"voiceFree,omitempty"`
	VoiceLibrary         bool     `json:"voiceLibrary,omitempty"`
	AudioReferences      int      `json:"audioReferences,omitempty"`
}

func defaultLoRAs(m radiance.Model) []string {
	var names []string
	for _, d := range m.DefaultLoRAs() {
		names = append(names, d.Name)
	}
	return names
}

// ModelCapabilities reads a model's card, classed by its Speed.
func ModelCapabilities(m radiance.Model) Set {
	c := cardCapabilities(m)
	return c.classed(m.Metadata.Speed)
}

func cardCapabilities(m radiance.Model) Set {
	switch {
	case m.Capabilities.Image:
		c := m.Capabilities
		out := Set{Kind: "image", Edit: c.ImageEdit, Inpaint: Inpaints(m),
			Strength: c.ImageEditStrength, Feather: Inpaints(m) && c.ImageMaskFeather,
			MaxPixels: c.ImageMaxPixels, MinPixels: m.Metadata.MinPixels, SizeMultiple: c.ImageSizeMultiple, DefaultSize: c.ImageDefaultSize, Batch: c.ImageMaxBatch, LoRAs: takesLoRAs(m),
			FixedSteps: c.ImageFixedSteps, DefaultSteps: cmp.Or(int(RequestDefault(m, "num_inference_steps")), c.ImageDefaultSteps),
			StepRange: c.ImageRecommendedSteps, GuidanceRange: c.ImageRecommendedGuidance, LoRARank: c.MaxLoRARank, DefaultLoRAs: defaultLoRAs(m), Transparent: c.ImageTransparent,
			Rebalance: c.ImageRebalance}
		out.Guidance = RequestDefault(m, "guidance_scale")
		if c.ImageGuidance != nil && out.Guidance == 0 {
			out.Guidance = *c.ImageGuidance
		}
		out.Negative = c.ImageNegative != nil && *c.ImageNegative
		out.DefaultSize = out.Lifted(out.DefaultSize)
		if c.ImageEdit {
			out.References = cmp.Or(int(c.ImageMaxRefs), MaxReferences)
		}
		return out
	case m.Capabilities.Video:
		// References is the composer's one first frame: a keyframe, or input_reference for a model
		// whose card says it starts from a picture. Radiance advertises a soundtrack schedule shift
		// only for a model that makes sound.
		references := 0
		inputs := VideoInputsOf(m)
		if cond := m.Capabilities.VideoImageCond; inputs.Keyframes || cond != nil && *cond {
			references = 1
		}
		return Set{Kind: "video", References: references, PromptTokens: m.Capabilities.VideoMaxText,
			Samplers: defaultFirst(m, "sampler", m.Capabilities.VideoSamplers), Schedulers: defaultFirst(m, "scheduler", m.Capabilities.VideoSchedulers),
			Audio: m.Capabilities.VideoAudioShift != nil, LoRAs: takesLoRAs(m),
			FixedSteps: m.Capabilities.VideoFixedSteps, MaxSteps: m.Capabilities.VideoMaxSteps,
			DefaultSteps: cmp.Or(int(RequestDefault(m, "num_inference_steps")), m.Capabilities.VideoDefaultSteps),
			StepRange:    m.Capabilities.VideoRecommendedSteps, LoRARank: m.Capabilities.MaxLoRARank, DefaultLoRAs: defaultLoRAs(m),
			LatentUpscale: m.Capabilities.VideoLatentUpscaleMax, RefineSteps: m.Capabilities.VideoUpscaleRefineSteps,
			Length: LengthOf(m), DefaultSize: m.Capabilities.VideoDefaultSize, StartFrame: inputs.Keyframes || !inputs.noPicture, EndFrame: inputs.Keyframes,
			KeyframesWithRefs: inputs.keyframesWithRefs, VideoReferences: inputs.images, VideoClips: inputs.videos, VideoSounds: inputs.audios, Song: inputs.song}
	// A card from before Radiance stated audio_kind isn't offered for audio.
	case m.Capabilities.Audio && m.Capabilities.AudioKind != "":
		a := m.Capabilities.AudioCapabilities
		// A cold model's card stays as its last load wrote it: one from before Radiance listed voices takes any name.
		free := a.AudioVoiceFree || a.AudioVoice && a.AudioVoices == nil
		return Set{Kind: "audio", AudioKind: a.AudioKind, MaxSeconds: a.AudioMaxSeconds, Instructions: a.AudioInstructions,
			InstructionsRequired: a.AudioInstructionsRequired, Voice: a.AudioVoice, BuiltInVoices: a.AudioVoices,
			VoiceFree: free, VoiceLibrary: a.AudioVoiceLibrary, AudioReferences: a.AudioMaxReferences}
	case m.Capabilities.Chat:
		return Set{Kind: "chat", Vision: m.Capabilities.ImageInput}
	case m.Capabilities.Embedding || m.Capabilities.Rerank:
		return Set{Kind: "embedding"}
	case m.Capabilities.ImageUpscale:
		return Set{Kind: "upscale"}
	case m.Capabilities.Mask:
		return Set{Kind: "mask"}
	case m.Stated():
		return Set{Kind: "other"}
	}
	return Set{Kind: "unknown"}
}

// RequestDefault is a number Radiance fills into a request that sends none, 0 where it fills none.
func RequestDefault(m radiance.Model, key string) float64 {
	var value float64
	_ = json.Unmarshal(m.RequestDefaults[key], &value)
	return value
}

// defaultFirst puts the choice Radiance's request_defaults name for key first when it is among the
// card's, so the first entry matches what Radiance runs when a request omits it.
func defaultFirst(m radiance.Model, key string, choices []string) []string {
	var def string
	_ = json.Unmarshal(m.RequestDefaults[key], &def)
	i := slices.Index(choices, def)
	if i <= 0 {
		return choices
	}
	return slices.Concat(choices[i:i+1], choices[:i], choices[i+1:])
}

// takesLoRAs says whether a model offers LoRAs: one whose card names the adapter bases it takes,
// unless the card says it applies none.
func takesLoRAs(m radiance.Model) bool {
	return len(m.Metadata.LoRABaseModels) > 0 && !m.NoLoRAs()
}

// Generates reports whether the model makes media from a job request.
func (c Set) Generates() bool { return c.Kind == "image" || c.Kind == "video" }

// WithLibrary adjusts a model's card for the Library: its default guidance, steps and size, and the
// Speed its record states.
func (c Set) WithLibrary(m radiance.Model, guidance float64, steps int, size, speed string) Set {
	c = c.WithLibraryGuidance(m, guidance)
	// The record's steps and size win when a job runs, held to the card's most, so they are the
	// defaults it shows.
	if steps > 0 && c.FixedSteps == 0 {
		c.DefaultSteps = steps
		if c.MaxSteps > 0 {
			c.DefaultSteps = min(steps, c.MaxSteps)
		}
	}
	if c.Generates() && size != "" {
		c.DefaultSize = c.Lifted(size)
	}
	return c.classed(cmp.Or(speed, m.Metadata.Speed))
}

// WithLibraryGuidance says whether a Library model's default guidance applies a negative prompt.
func (c Set) WithLibraryGuidance(m radiance.Model, guidance float64) Set {
	if c.Generates() && guidance > 0 {
		c.Negative = Guided(m, guidance)
	}
	return c
}

// Guided says whether a guidance scale applies a negative prompt on a model: past the scale its card
// says turns guidance off, else as the card says it does by default, else past 1.
func Guided(m radiance.Model, guidance float64) bool {
	switch c := m.Capabilities; {
	case c.ImageGuidanceOff != nil:
		return guidance > *c.ImageGuidanceOff
	case c.ImageNegative != nil:
		return *c.ImageNegative
	}
	return guidance > 1
}

// Inpaints reports whether a model's card says its edits take a mask: an edit model whose card
// says so, as models that edit by instruction only refuse masks.
func Inpaints(m radiance.Model) bool {
	c := m.Capabilities
	return c.ImageEdit && c.ImageMask != nil && *c.ImageMask
}
