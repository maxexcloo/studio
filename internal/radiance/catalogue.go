package radiance

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"reflect"
	"slices"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/models"
)

type Model struct {
	ID string `json:"id"`
	// State is the model's place in Radiance's router: cold, loading, resident, closing, failed or parked.
	State string `json:"state"`
	// MaxModelLen is a text model's context in tokens, prompt and reply together; 0 where the card
	// doesn't say.
	MaxModelLen int `json:"max_model_len"`
	// Virtual marks a pool card, whose Pool lists its members; its capabilities are those of the
	// member a request would reach now.
	Virtual bool     `json:"virtual"`
	Pool    []string `json:"pool"`
	// RoutesTo is the member a request to a pool would reach now.
	RoutesTo string `json:"routes_to"`
	// Parent is the model an alias, virtual name or adapter runs on; Catalogue lists only models
	// without one.
	Parent string `json:"parent"`
	// Member marks a card a pool lists: a request may name it to force it, but no list offers it.
	Member bool `json:"-"`
	// Metadata holds the facts radiance.yaml states for the model; Studio reads its own keys.
	Metadata struct {
		// Name is the model's display name, which radiance.yaml states as display_name.
		Name string `json:"display_name"`
		// Brand is the family's display name, such as "Ideogram 4.6"; FamilyName is its key.
		Brand      string `json:"brand"`
		Civitai    string `json:"civitai"`
		FamilyName string `json:"family_name"`
		// LoRABaseModels are the adapter base_model values a generator takes; none without it.
		LoRABaseModels []string `json:"lora_base_models"`
		// Speed is "fast" or "quality", the class a generation model is chosen by.
		Speed string `json:"speed"`
		// MinPixels is the fewest pixels an image model draws well at, for one that needs more than a
		// draft's megapixel.
		MinPixels int `json:"min_pixels"`
	} `json:"metadata"`
	Capabilities Capabilities `json:"capabilities"`
	// RequestDefaults is what Radiance fills into a request that leaves a field out, such as
	// num_inference_steps and guidance_scale; a field the request sends wins.
	RequestDefaults map[string]json.RawMessage `json:"request_defaults"`
	Card            json.RawMessage            `json:"-"`
}

// Capabilities is what a model's card says it can do.
type Capabilities struct {
	Image     bool `json:"image_generation"`
	ImageEdit bool `json:"image_edit"`
	// ImageMask says whether an edit model's edits take a mask, which instruction edits don't;
	// nil while Radiance's card does not say, when the image limits below are 0.
	ImageMask *bool `json:"image_edit_mask"`
	// ImageEditStrength says whether an edit may start from its first picture at a strength below
	// 1; ImageMaskFeather and ImageMaskCrop whether a masked edit softens the mask's edge and
	// makes only the box around the mask, putting it back at the picture's own size.
	ImageEditStrength bool `json:"image_edit_strength"`
	ImageMaskFeather  bool `json:"image_edit_mask_feather"`
	ImageMaskCrop     bool `json:"image_edit_mask_crop"`
	// ImageMaxRefs is how many pictures an edit takes, a float because a pool's card writes it
	// as one (8.0); ImageMaxPixels and ImageSizeMultiple bound the size an image model makes.
	ImageMaxRefs      float64 `json:"image_max_ref_images"`
	ImageMaxPixels    int     `json:"image_max_output_pixels"`
	ImageSizeMultiple int     `json:"image_size_multiple"`
	// ImageDefaultSize and VideoDefaultSize are the "WxH" a model makes when a request names
	// no size, its request defaults included; empty while the card doesn't say.
	ImageDefaultSize string `json:"image_default_size"`
	VideoDefaultSize string `json:"video_default_size"`
	// ImageMaxBatch is how many images one request makes, 0 while the card doesn't say.
	ImageMaxBatch int `json:"image_max_batch"`
	// ImageTransparent says whether an image model makes a transparent background; false
	// while the card doesn't say.
	ImageTransparent bool `json:"image_transparent"`
	// ImageNegative says whether an image model applies a negative prompt, nil while the card
	// doesn't say. ImageGuidance is its default guidance, omitted for an unguided model;
	// ImageGuidanceOff is the scale at which guidance turns off; ImageRebalance lists the
	// rebalance values the model accepts (booleans and preset names); ImageFixedSteps is the
	// only step count a distilled model takes, else ImageDefaultSteps its default.
	ImageNegative     *bool    `json:"image_negative_prompt"`
	ImageGuidance     *float64 `json:"image_default_guidance"`
	ImageGuidanceOff  *float64 `json:"image_guidance_off,omitempty"`
	ImageRebalance    []any    `json:"image_rebalance,omitempty"`
	ImageFixedSteps   int      `json:"image_fixed_steps"`
	ImageDefaultSteps int      `json:"image_default_steps"`
	Video             bool     `json:"video_generation"`
	// VideoMaxRefs, VideoMaxRefVideos and VideoMaxRefAudios are how many pictures, clips and
	// sounds a video model reads under ref2va.
	VideoMaxRefs      int `json:"video_max_ref_images"`
	VideoMaxRefVideos int `json:"video_max_ref_videos"`
	VideoMaxRefAudios int `json:"video_max_ref_audios"`
	// VideoGuideAudio says whether a video model takes a song as its soundtrack (guide_audio).
	VideoGuideAudio bool `json:"video_guide_audio"`
	// VideoFixedSteps is the only step count a distilled video model takes, else
	// VideoDefaultSteps is its default and VideoMaxSteps its most; all 0 while the card doesn't say.
	VideoFixedSteps   int `json:"video_fixed_steps"`
	VideoDefaultSteps int `json:"video_default_steps"`
	VideoMaxSteps     int `json:"video_max_steps"`
	// VideoImageCond says whether a video model starts from a picture (input_reference);
	// nil while Radiance's card does not say.
	VideoImageCond *bool `json:"video_image_cond"`
	// VideoKeyframes says whether a video model reads first_frame and last_frame file parts;
	// nil while Radiance's card does not say. VideoKeyframesWithRefs says whether those
	// keyframes can be combined with ref_* reference media in the same request.
	VideoKeyframes         *bool `json:"video_keyframes"`
	VideoKeyframesWithRefs bool  `json:"video_keyframes_with_refs"`
	// A video model makes VideoMinFrames to VideoMaxFrames frames in one window, and up to
	// VideoMaxLongFrames frames via rolling-window continuation, in steps of VideoFrameStep at
	// VideoFPSNum/VideoFPSDen frames a second; all 0 while Radiance's card does not say.
	VideoMinFrames     int      `json:"video_min_frames"`
	VideoMaxFrames     int      `json:"video_max_frames"`
	VideoMaxLongFrames int      `json:"video_max_long_frames"`
	VideoFrameStep     int      `json:"video_frame_step"`
	VideoFPSNum        int      `json:"video_fps_num"`
	VideoFPSDen        int      `json:"video_fps_den"`
	VideoMaxText       int      `json:"video_max_text"`
	VideoSamplers      []string `json:"video_samplers"`
	VideoSchedulers    []string `json:"video_schedulers"`
	VideoAudioShift    *float64 `json:"video_audio_shift"`
	// Chat is a model that answers as text, never one that only transcribes (UnmarshalJSON).
	Chat bool `json:"chat"`
	// AudioInput is a chat or speech recognition model that reads audio.
	AudioInput bool `json:"audio"`
	// ImageInput is a chat model that reads images.
	ImageInput bool `json:"image"`
	Tools      bool `json:"tools"`
	// Documents is a chat model that reads PDFs and text files as file parts.
	Documents bool `json:"documents"`
	// Reasoning is a chat model that thinks before it answers, at a reasoning effort.
	Reasoning bool `json:"reasoning"`
	// ReasoningEfforts are the only efforts its template takes, none among them; empty where it takes any word
	// or the card doesn't say.
	ReasoningEfforts []string `json:"reasoning_efforts"`
	// Grammar is a chat model that holds its reply to a JSON object on request (response_format).
	Grammar   bool `json:"grammar"`
	Embedding bool `json:"embedding"`
	Rerank    bool `json:"rerank"`
	// ImageUpscale is a model that upscales stills on /v1/images/edits, restoring at one of
	// UpscaleScales. VideoUpscale, nil while the card doesn't say, is one that also upscales
	// clips of up to UpscaleMaxFrames frames on /v1/videos, making each side at most
	// UpscaleMaxClipSide and a multiple of UpscaleClipMultiple. UpscaleStrength is one that blends
	// the resized source back in below a strength of 1.
	ImageUpscale        bool  `json:"image_upscale"`
	VideoUpscale        *bool `json:"video_upscale"`
	UpscaleScales       []int `json:"upscale_scales"`
	UpscaleMaxFrames    int   `json:"upscale_max_frames"`
	UpscaleMaxClipSide  int   `json:"upscale_max_clip_side"`
	UpscaleClipMultiple int   `json:"upscale_clip_size_multiple"`
	UpscaleStrength     bool  `json:"upscale_strength"`
	// Mask is a model that masks a picture's subject on /v1/images/mask.
	Mask bool `json:"image_mask"`
	// LoRAs says whether a generation model applies LoRAs; nil while the card doesn't say.
	// MaxLoRARank is the rank its LoRA combination is sized for, past which Radiance truncates.
	LoRAs       *bool `json:"loras"`
	MaxLoRARank int   `json:"max_lora_rank"`
	// VideoLatentUpscaleMax and VideoUpscaleRefineSteps are a video model's latent upscaler
	// largest scale factor and default refine steps; 0 while the card doesn't say.
	VideoLatentUpscaleMax   float64 `json:"video_latent_upscale_max,omitempty"`
	VideoUpscaleRefineSteps int     `json:"video_upscale_refine_steps,omitempty"`
	// The Recommended ranges are the [low, high] steps and guidance an image model works well
	// in, and a video model's steps; nil while the card doesn't say, and guidance for an unguided model.
	ImageRecommendedSteps    []float64 `json:"image_recommended_steps"`
	ImageRecommendedGuidance []float64 `json:"image_recommended_guidance"`
	VideoRecommendedSteps    []float64 `json:"video_recommended_steps"`
	AudioCapabilities
}

// UnmarshalJSON reads a card's capabilities, taking chat from a speech recognition model: Radiance
// says it of any model with a chat template. A model that hears audio but takes neither tools nor
// documents only transcribes.
func (c *Capabilities) UnmarshalJSON(raw []byte) error {
	type card Capabilities
	if err := json.Unmarshal(raw, (*card)(c)); err != nil {
		return err
	}
	c.Chat = c.Chat && (!c.AudioInput || c.Tools || c.Documents)
	return nil
}

func (c *Client) Catalogue(ctx context.Context, db *models.Store, account accounts.Account) ([]Model, error) {
	listed, err := c.listed(ctx)
	if err != nil {
		return nil, err
	}
	cards, err := listed.read()
	if err != nil {
		return nil, err
	}
	var restricted *models.Restricted
	if !account.Access.Features["uncensoredModels"] {
		restricted, err = db.RestrictedModels(ctx)
		if err != nil {
			return nil, err
		}
	}
	known, err := db.ModelCapabilities(ctx)
	if err != nil {
		return nil, err
	}
	knownPixels, err := db.ModelMinPixels(ctx)
	if err != nil {
		return nil, err
	}
	seen, seenPixels := map[string]json.RawMessage{}, map[string]int{}
	models := []Model{}
	for _, card := range cards.models {
		model := card.Model
		// An alias (chat/<id>), virtual name or adapter runs on its parent, which is listed itself.
		if model.Parent != "" {
			continue
		}
		// A pool's members share its restriction.
		pool, member := cards.poolOf[model.ID]
		model.Member = member
		switch capabilities, recalled := recallCaps(model.State, card.capabilities, known[model.ID]); {
		case recalled:
			if !model.Recall(capabilities) {
				continue
			}
		case capabilities != nil && !bytes.Equal(capabilities, known[model.ID]):
			seen[model.ID] = capabilities
		}
		// The fleet file states these, so a card carries them even while Radiance forgets the rest.
		if least := model.Metadata.MinPixels; least != knownPixels[model.ID] && (known[model.ID] != nil || seen[model.ID] != nil) {
			seenPixels[model.ID] = least
		}
		if account.AllowsModel(model.ID) && !restricted.Has(model.ID) && !restricted.Has(pool) {
			models = append(models, model)
		}
	}

	if len(seen) > 0 {
		if err := db.SaveModelCapabilities(ctx, seen); err != nil {
			return nil, err
		}
	}
	if len(seenPixels) > 0 {
		if err := db.SaveModelMinPixels(ctx, seenPixels); err != nil {
			return nil, err
		}
	}
	return models, nil
}

// Recall gives a card that states no capabilities, or only its kind, those Radiance last listed for it, on the model
// and in its card alike: Radiance forgets a model's when it restarts until the model opens again.
// It reports whether the card now holds them.
func (m *Model) Recall(stored json.RawMessage) bool {
	var fields map[string]json.RawMessage
	if stored == nil || json.Unmarshal(m.Card, &fields) != nil || fields == nil {
		return false
	}
	// Read into capabilities of its own, as the model's may be shared with every other reader's.
	var capabilities Capabilities
	if live := present(fields["capabilities"]); live != nil {
		_ = json.Unmarshal(live, &capabilities)
	}
	fields["capabilities"] = stored
	card, err := json.Marshal(fields)
	if err != nil || json.Unmarshal(stored, &capabilities) != nil {
		return false
	}
	m.Card, m.Capabilities = card, capabilities
	return true
}

// Stated reports whether the model's card lists capabilities, which Radiance learns of a model
// only once it has opened.
func (m Model) Stated() bool {
	var card struct {
		Capabilities json.RawMessage `json:"capabilities"`
	}
	return json.Unmarshal(m.Card, &card) == nil && present(card.Capabilities) != nil
}

// Closed reports whether the model's card says Radiance would have to load it, or is loading it, to
// answer. A state Studio doesn't know, or none, says nothing, so it isn't closed.
func (m Model) Closed() bool {
	return slices.Contains([]string{"cold", "loading", "closing", "failed", "parked"}, m.State)
}

// ModelNamed is the model id names among models, or one with only its ID where it isn't listed.
func ModelNamed(models []Model, id string) Model {
	if i := slices.IndexFunc(models, func(m Model) bool { return m.ID == id }); i >= 0 {
		return models[i]
	}
	return Model{ID: id}
}

// ResidentChat is a chat model already open on Radiance: preferred when it is, else the first.
// Work that must answer quickly uses it, so it never waits for a model to load.
func ResidentChat(models []Model, preferred string) (string, bool) {
	first := ""
	for _, m := range models {
		if !m.Capabilities.Chat || m.State != "resident" {
			continue
		}
		if m.ID == preferred {
			return m.ID, true
		}
		first = cmp.Or(first, m.ID)
	}
	return first, first != ""
}

// Brands maps each family key the cards name to its display name, such as "Ideogram 4.6".
func Brands(models []Model) map[string]string {
	brands := map[string]string{}
	for _, model := range models {
		if model.Metadata.FamilyName != "" && model.Metadata.Brand != "" {
			brands[model.Metadata.FamilyName] = model.Metadata.Brand
		}
	}
	return brands
}

// FamilyOf is a model's family as its card states it, or else a pool that lists it, a member of the
// pool it is or another member of its pool; "" where none does.
func FamilyOf(models []Model, id string) string {
	card := ModelNamed(models, id)
	if card.Metadata.FamilyName != "" {
		return card.Metadata.FamilyName
	}
	for _, m := range models {
		if m.Metadata.FamilyName != "" && (slices.Contains(m.Pool, id) || slices.Contains(card.Pool, m.ID)) {
			return m.Metadata.FamilyName
		}
	}
	for _, pool := range models {
		if !slices.Contains(pool.Pool, id) {
			continue
		}
		for _, member := range pool.Pool {
			if family := ModelNamed(models, member).Metadata.FamilyName; family != "" {
				return family
			}
		}
	}
	return ""
}

// Kin are the keys a model's prompting guide may be filed under, the first that has one winning: its
// family (FamilyOf), that of a model only the cloud serves (modelnames.HostedFamily), or its own ID when it has neither, then
// for a model Radiance doesn't list, as another cloud model is, the family its ID names (modelnames.CloudFamilyOf).
func Kin(models []Model, id string) []string {
	if family := modelnames.HostedFamily(id); family != "" {
		return []string{family}
	}
	if family := FamilyOf(models, id); family != "" {
		return []string{family}
	}
	kin := []string{id}
	if named := modelnames.CloudFamilyOf(id); named != "" && named != id && !slices.ContainsFunc(models, func(m Model) bool { return m.ID == id }) {
		kin = append(kin, named)
	}
	return kin
}

// NameOfCard names a model whose card is in hand as modelnames.Of does, with the card's own name
// for a Studio whose Library hasn't read the cards.
func NameOfCard(ctx context.Context, db *models.Store, id string, card Model) string {
	if name := db.LibraryName(ctx, "model", id); name != id {
		return name
	}
	return cmp.Or(card.Metadata.Name, modelnames.FromID(id))
}

// fewer reports whether one capabilities object lists fewer fields than another.
func fewer(one, other json.RawMessage) bool {
	var a, b map[string]json.RawMessage
	return json.Unmarshal(one, &a) == nil && json.Unmarshal(other, &b) == nil && len(a) < len(b)
}

// present compacts a card's capabilities object, or returns nil when the card states none.
func present(raw json.RawMessage) json.RawMessage {
	var out bytes.Buffer
	if json.Compact(&out, raw) != nil || out.String() == "null" || out.String() == "{}" {
		return nil
	}
	return out.Bytes()
}

// DefaultLoRA is an adapter a card fills into a request that names none.
type DefaultLoRA struct {
	Name   string  `json:"name"`
	Weight float64 `json:"weight"`
}

// DefaultLoRAs are the adapters the card's request defaults name, such as a 4-step variant's
// Lightning adapter.
func (m Model) DefaultLoRAs() []DefaultLoRA {
	var loras []DefaultLoRA
	_ = json.Unmarshal(m.RequestDefaults["loras"], &loras)
	return loras
}

// SharesDefaults reports whether Radiance fills the same fields into a request naming m as into one
// naming other, as their cards state them.
func (m Model) SharesDefaults(other Model) bool {
	return reflect.DeepEqual(m.filled(), other.filled())
}

// filled is the card's request defaults as values, so how their JSON is written doesn't count.
func (m Model) filled() map[string]any {
	out := make(map[string]any, len(m.RequestDefaults))
	for field, raw := range m.RequestDefaults {
		var value any
		_ = json.Unmarshal(raw, &value)
		out[field] = value
	}
	return out
}

// recallCaps is a card's capabilities, or those Radiance last listed where recalled: it forgets a
// model's when it restarts until the model opens again, listing none or only its kind ({"chat":true}).
func recallCaps(state string, live, stored json.RawMessage) (caps json.RawMessage, recalled bool) {
	caps = present(live)
	if stored != nil && (caps == nil || state != "resident" && !bytes.Equal(caps, stored) && fewer(caps, stored)) {
		return stored, true
	}
	return caps, false
}

// Card is a model's card as Radiance lists it, empty where it isn't listed.
func (c *Client) Card(ctx context.Context, model string) (Model, error) {
	listed, err := c.listed(ctx)
	if err != nil {
		return Model{}, err
	}
	cards, err := listed.read()
	if err != nil {
		return Model{}, err
	}
	i := slices.IndexFunc(cards.models, func(m listedCard) bool { return m.ID == model })
	if i < 0 {
		return Model{}, nil
	}
	card := cards.models[i]
	m := card.Model
	if c.Fits != nil {
		if known, err := c.Fits.ModelCapabilities(ctx); err == nil {
			if caps, recalled := recallCaps(m.State, card.capabilities, known[m.ID]); recalled {
				m.Recall(caps)
			}
		}
	}
	return m, nil
}
