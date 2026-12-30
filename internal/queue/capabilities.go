package queue

import (
	"cmp"
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// Capabilities is what a job request can set for a Radiance model, read from its model card.
type Capabilities struct {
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
	// Library guide says (store.Prompting).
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

// VideoLength is a video model's clips: MinFrames to MaxFrames frames in one go (and up to
// MaxLongFrames in parts, each starting from the last frame of the one before) in steps of FrameStep, played at FPS. Radiance
// rounds a requested length up to the next clip it makes.
type VideoLength struct {
	MinFrames     int     `json:"minFrames"`
	MaxFrames     int     `json:"maxFrames"`
	MaxLongFrames int     `json:"maxLongFrames,omitempty"`
	FrameStep     int     `json:"frameStep"`
	FPS           float64 `json:"fps"`
}

// WithoutParts leaves out the lengths a model only reaches in parts, for an account whose prompts
// Studio can't write.
func (c Capabilities) WithoutParts() Capabilities {
	if c.Length != nil {
		length := *c.Length
		length.MaxLongFrames = 0
		c.Length = &length
	}
	return c
}

// madeFrames rounds a clip's frames up to the next length the model makes.
func (l VideoLength) madeFrames(frames int) int {
	frames = max(frames, l.MinFrames)
	if over := (frames - l.MinFrames) % l.FrameStep; over > 0 {
		frames += l.FrameStep - over
	}
	return frames
}

// Made is how long a clip asked for at seconds runs: its frames rounded up to the next length the
// model makes, in one go or in parts.
func (l VideoLength) Made(seconds float64) float64 {
	parts := partLengths(&l, seconds)
	if len(parts) == 0 {
		return float64(l.madeFrames(int(math.Ceil(seconds*l.FPS-1e-9)))) / l.FPS
	}
	// Each part after the first repeats a frame, which joining them drops.
	made := -float64(len(parts)-1) / l.FPS
	for _, part := range parts {
		made += part
	}
	return made
}

func videoLength(m radiance.Model) *VideoLength {
	c := m.Capabilities
	if c.VideoMaxFrames <= 0 || c.VideoFrameStep <= 0 || c.VideoFPSNum <= 0 || c.VideoFPSDen <= 0 {
		return nil
	}
	longFrames := 0
	if inputs := videoInputsOf(m); c.VideoMaxLongFrames > c.VideoMaxFrames && (inputs.keyframes || !inputs.noPicture) {
		longFrames = c.VideoMaxLongFrames
	}
	return &VideoLength{MinFrames: c.VideoMinFrames, MaxFrames: c.VideoMaxFrames, MaxLongFrames: longFrames, FrameStep: c.VideoFrameStep,
		FPS: float64(c.VideoFPSNum) / float64(c.VideoFPSDen)}
}

// StandardPixels is the canvas Chat, MCP and Recreate make in a shape they choose, where the card
// names no default size.
const StandardPixels = 1024 * 1024

// Area is the canvas a shape Studio chooses is made at: the card's default size's, since some
// models make broken pictures well below it, else StandardPixels.
func (c Capabilities) Area() int {
	if width, height := radiance.Size(c.DefaultSize); width > 0 && height > 0 {
		return width * height
	}
	return StandardPixels
}

// Fit is a width:height ratio at about area pixels, within the pixels the card allows and no fewer
// than it needs, each side a multiple of its size multiple, else 16. The composer sizes pictures the
// same way (fit in profile.ts): testdata/sizing_golden.json holds the two together.
func (c Capabilities) Fit(ratio float64, area int) string {
	area = max(area, c.floor())
	if c.MaxPixels > 0 {
		area = min(area, c.MaxPixels)
	}
	multiple := c.multiple()
	w, h := math.Sqrt(float64(area)*ratio), math.Sqrt(float64(area)/ratio)
	// A side a hair under its multiple by floating point is on it.
	side := func(v float64) int {
		return max(multiple, int(math.Floor(v/float64(multiple)+1e-9))*multiple)
	}
	return c.stepUp(side(w), side(h), ratio)
}

func (c Capabilities) multiple() int { return cmp.Or(c.SizeMultiple, 16) }

// floor is the fewest pixels the model is run at: its MinPixels, held to its most.
func (c Capabilities) floor() int {
	if c.MaxPixels > 0 {
		return min(c.MinPixels, c.MaxPixels)
	}
	return c.MinPixels
}

// stepUp is a size whose sides were rounded down, grown a step at a time, the side short of the ratio
// first and a square's both at once, until it has the model's fewest pixels. One that would pass its most stays as it is: where
// the two are equal, only some shapes land on them exactly.
func (c Capabilities) stepUp(width, height int, ratio float64) string {
	w, h := width, height
	for w*h < c.floor() {
		m := c.multiple()
		switch {
		case ratio == 1 && w == h && (c.MaxPixels <= 0 || (w+m)*(h+m) <= c.MaxPixels):
			w, h = w+m, h+m
		case float64(w)/float64(h) > ratio:
			h += m
		default:
			w += m
		}
		if c.MaxPixels > 0 && w*h > c.MaxPixels {
			return fmt.Sprintf("%dx%d", width, height)
		}
	}
	return fmt.Sprintf("%dx%d", w, h)
}

// lift is a size with at least the model's fewest pixels, at the same shape, and whether the one
// given was short of them by more than rounding its sides down to the model's multiple explains.
func (c Capabilities) lift(width, height int) (size string, short bool) {
	size = fmt.Sprintf("%dx%d", width, height)
	m := c.multiple()
	w, h := width/m*m, height/m*m
	if width <= 0 || height <= 0 || w*h >= c.floor() {
		return size, false
	}
	ratio := float64(width) / float64(height)
	if (w+m)*(h+m) > c.floor() {
		return c.stepUp(max(w, m), max(h, m), ratio), false
	}
	return c.Fit(ratio, c.floor()), true
}

// lifted is a "WxH" size with at least the model's fewest pixels; one that doesn't read stays.
func (c Capabilities) lifted(size string) string {
	if w, h := radiance.Size(size); w > 0 && h > 0 {
		size, _ = c.lift(w, h)
	}
	return size
}

// fitted is a size held to what the model makes: one past its most takes the most it makes at that
// shape, and one short of its fewest those.
func (c Capabilities) fitted(width, height int) string {
	if c.MaxPixels > 0 && width*height > c.MaxPixels {
		return c.Fit(float64(width)/float64(height), c.MaxPixels)
	}
	size, _ := c.lift(width, height)
	return size
}

// CheckLeast refuses an image size under the fewest pixels the model draws well at, naming the
// smallest it makes in that shape.
func (c Capabilities) CheckLeast(width, height int) error {
	if least, short := c.lift(width, height); short {
		return fmt.Errorf("%w: %dx%d is smaller than this model makes (%d pixels); choose at least %s", ErrInvalidJob, width, height, c.floor(), least)
	}
	return nil
}

// Draft is the size a draft is made at in a width:height ratio, or for 0 in the offered shape
// nearest the card's default size: about StandardPixels, less where the model's own size is smaller, and never under its
// MinPixels.
func (c Capabilities) Draft(ratio float64) string {
	width, height := radiance.Size(c.DefaultSize)
	own := width * height
	if ratio == 0 {
		if own > 0 && own <= DraftThreshold && own >= c.MinPixels {
			return c.DefaultSize
		}
		ratio = 1
		if own > 0 {
			ratio = offeredRatio(width, height)
		}
	}
	return c.Fit(ratio, min(c.Area(), StandardPixels))
}

// Ratio reads a width:height aspect such as 16:9, refusing one past 4:1 either way.
func Ratio(aspect string) (float64, bool) {
	w, h, ok := strings.Cut(aspect, ":")
	x, errX := strconv.ParseFloat(w, 64)
	y, errY := strconv.ParseFloat(h, 64)
	if !ok || errX != nil || errY != nil || x <= 0 || y <= 0 || x/y > 4 || y/x > 4 {
		return 0, false
	}
	return x / y, true
}

func defaultLoRAs(m radiance.Model) []string {
	var names []string
	for _, d := range m.DefaultLoRAs() {
		names = append(names, d.Name)
	}
	return names
}

// ModelCapabilities reads a model's card, classed by its Speed.
func ModelCapabilities(m radiance.Model) Capabilities {
	c := cardCapabilities(m)
	return c.classed(m.Metadata.Speed)
}

func cardCapabilities(m radiance.Model) Capabilities {
	switch {
	case m.Capabilities.Image:
		c := m.Capabilities
		out := Capabilities{Kind: "image", Edit: c.ImageEdit, Inpaint: inpaints(m),
			Strength: c.ImageEditStrength, Feather: inpaints(m) && c.ImageMaskFeather,
			MaxPixels: c.ImageMaxPixels, MinPixels: m.Metadata.MinPixels, SizeMultiple: c.ImageSizeMultiple, DefaultSize: c.ImageDefaultSize, Batch: c.ImageMaxBatch, LoRAs: takesLoRAs(m),
			FixedSteps: c.ImageFixedSteps, DefaultSteps: cmp.Or(int(requestDefault(m, "num_inference_steps")), c.ImageDefaultSteps),
			StepRange: c.ImageRecommendedSteps, GuidanceRange: c.ImageRecommendedGuidance, LoRARank: c.MaxLoRARank, DefaultLoRAs: defaultLoRAs(m), Transparent: c.ImageTransparent,
			Rebalance: c.ImageRebalance}
		out.Guidance = requestDefault(m, "guidance_scale")
		if c.ImageGuidance != nil && out.Guidance == 0 {
			out.Guidance = *c.ImageGuidance
		}
		out.Negative = c.ImageNegative != nil && *c.ImageNegative
		out.DefaultSize = out.lifted(out.DefaultSize)
		if c.ImageEdit {
			out.References = cmp.Or(int(c.ImageMaxRefs), MaxReferences)
		}
		return out
	case m.Capabilities.Video:
		// References is the composer's one first frame: a keyframe, or input_reference for a model
		// whose card says it starts from a picture. Radiance advertises a soundtrack schedule shift
		// only for a model that makes sound.
		references := 0
		inputs := videoInputsOf(m)
		if cond := m.Capabilities.VideoImageCond; inputs.keyframes || cond != nil && *cond {
			references = 1
		}
		return Capabilities{Kind: "video", References: references, PromptTokens: m.Capabilities.VideoMaxText,
			Samplers: defaultFirst(m, "sampler", m.Capabilities.VideoSamplers), Schedulers: defaultFirst(m, "scheduler", m.Capabilities.VideoSchedulers),
			Audio: m.Capabilities.VideoAudioShift != nil, LoRAs: takesLoRAs(m),
			FixedSteps: m.Capabilities.VideoFixedSteps, MaxSteps: m.Capabilities.VideoMaxSteps,
			DefaultSteps: cmp.Or(int(requestDefault(m, "num_inference_steps")), m.Capabilities.VideoDefaultSteps),
			StepRange:    m.Capabilities.VideoRecommendedSteps, LoRARank: m.Capabilities.MaxLoRARank, DefaultLoRAs: defaultLoRAs(m),
			LatentUpscale: m.Capabilities.VideoLatentUpscaleMax, RefineSteps: m.Capabilities.VideoUpscaleRefineSteps,
			Length: videoLength(m), DefaultSize: m.Capabilities.VideoDefaultSize, StartFrame: inputs.keyframes || !inputs.noPicture, EndFrame: inputs.keyframes,
			KeyframesWithRefs: inputs.keyframesWithRefs, VideoReferences: inputs.images, VideoClips: inputs.videos, VideoSounds: inputs.audios, Song: inputs.song}
	// A card from before Radiance stated audio_kind isn't offered for audio.
	case m.Capabilities.Audio && m.Capabilities.AudioKind != "":
		a := m.Capabilities.AudioCapabilities
		// A cold model's card stays as its last load wrote it: one from before Radiance listed voices takes any name.
		free := a.AudioVoiceFree || a.AudioVoice && a.AudioVoices == nil
		return Capabilities{Kind: "audio", AudioKind: a.AudioKind, MaxSeconds: a.AudioMaxSeconds, Instructions: a.AudioInstructions,
			InstructionsRequired: a.AudioInstructionsRequired, Voice: a.AudioVoice, BuiltInVoices: a.AudioVoices,
			VoiceFree: free, VoiceLibrary: a.AudioVoiceLibrary, AudioReferences: a.AudioMaxReferences}
	case m.Capabilities.Chat:
		return Capabilities{Kind: "chat", Vision: m.Capabilities.ImageInput}
	case m.Capabilities.Embedding || m.Capabilities.Rerank:
		return Capabilities{Kind: "embedding"}
	case m.Capabilities.ImageUpscale:
		return Capabilities{Kind: "upscale"}
	case m.Capabilities.Mask:
		return Capabilities{Kind: "mask"}
	case m.Stated():
		return Capabilities{Kind: "other"}
	}
	return Capabilities{Kind: "unknown"}
}

// requestDefault is a number Radiance fills into a request that sends none, 0 where it fills none.
func requestDefault(m radiance.Model, key string) float64 {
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

// Speeds are the two classes people choose generation models by, fastest first.
var Speeds = []string{store.SpeedFast, store.SpeedQuality}

// Tiers are the finer steps within the Speeds, fastest first, that Studio's own choices rank by.
var Tiers = []string{"turbo", "fast", "standard", "quality"}

// SpeedOf is the class a tier belongs to: turbo and fast are Fast, standard and quality are
// Quality; anything else is neither. Nothing else maps one to the other.
func SpeedOf(tier string) string {
	switch slices.Index(Tiers, tier) {
	case 0, 1:
		return store.SpeedFast
	case 2, 3:
		return store.SpeedQuality
	}
	return ""
}

// Tier is where the model ranks within its Speed, from its step count: steps when a request sets
// them, else its fixed or default ones. Up to 4 steps is turbo, up to 16 fast and more quality; a
// model without a step count is standard. A stated Speed wins over the count: one that suggests the
// other class ranks nearest it.
func (c Capabilities) Tier(steps int) string {
	tier := c.stepTier(steps)
	switch {
	case c.Speed == "" || SpeedOf(tier) == c.Speed:
		return tier
	case c.Speed == store.SpeedFast:
		return "fast"
	}
	return "standard"
}

func (c Capabilities) stepTier(steps int) string {
	switch steps = cmp.Or(steps, c.FixedSteps, c.DefaultSteps); {
	case steps <= 0:
		return "standard"
	case steps <= 4:
		return "turbo"
	case steps <= 16:
		return "fast"
	}
	return "quality"
}

// Distilled reports whether the model runs at the few steps, or the one count, it was trained for,
// whatever its Speed: a slow model may still take few steps.
func (c Capabilities) Distilled(steps int) bool {
	return c.FixedSteps > 0 || SpeedOf(c.stepTier(steps)) == store.SpeedFast
}

// classed sets a generation model's Speed: the one stated, else its step count's.
func (c Capabilities) classed(stated string) Capabilities {
	c.Speed = ""
	switch {
	case !c.Generates():
	case slices.Contains(Speeds, stated):
		c.Speed = stated
	default:
		c.Speed = SpeedOf(c.stepTier(0))
	}
	return c
}

// Generates reports whether the model makes media from a job request.
func (c Capabilities) Generates() bool { return c.Kind == "image" || c.Kind == "video" }

func (c Capabilities) settings() []string {
	if !c.Generates() {
		return nil
	}
	settings := []string{"prompt"}
	if c.Negative {
		settings = append(settings, "negative_prompt")
	}
	settings = append(settings, "seed")
	if c.Kind == "video" && len(c.Samplers) > 0 {
		settings = append(settings, "sampler")
	}
	if c.Kind == "video" && len(c.Schedulers) > 0 {
		settings = append(settings, "scheduler")
	}
	return settings
}

// WithLibrary adjusts a model's card for the Library: its default guidance, steps and size, and the
// Speed its record states.
func (c Capabilities) WithLibrary(m radiance.Model, guidance float64, steps int, size, speed string) Capabilities {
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
		c.DefaultSize = c.lifted(size)
	}
	return c.classed(cmp.Or(speed, m.Metadata.Speed))
}

// WithLibraryGuidance says whether a Library model's default guidance applies a negative prompt.
func (c Capabilities) WithLibraryGuidance(m radiance.Model, guidance float64) Capabilities {
	if c.Generates() && guidance > 0 {
		c.Negative = guided(m, guidance)
	}
	return c
}

// guided says whether a guidance scale applies a negative prompt on a model: past the scale its card
// says turns guidance off, else as the card says it does by default, else past 1.
func guided(m radiance.Model, guidance float64) bool {
	switch c := m.Capabilities; {
	case c.ImageGuidanceOff != nil:
		return guidance > *c.ImageGuidanceOff
	case c.ImageNegative != nil:
		return *c.ImageNegative
	}
	return guidance > 1
}

// Describe names the settings this model's requests take, for a prompt writer.
func (c Capabilities) Describe() string {
	text := "text"
	if c.PromptTokens > 0 {
		text = "text of at most " + strconv.Itoa(c.PromptTokens) + " tokens"
	}
	hints := map[string]string{
		"prompt": text, "negative_prompt": text, "seed": "integer, -1 for random",
		"sampler": "one of " + strings.Join(c.Samplers, ", "), "scheduler": "one of " + strings.Join(c.Schedulers, ", "),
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
	case "scheduler":
		return isText && slices.Contains(c.Schedulers, text)
	}
	return false
}
