package radiance

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

// H3Family is MiniMax H3's model family (H3 and FastH3), whose prompts take its own format.
const H3Family = "minimax_h3"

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
	// Preset is the preset that chose the model, or nil where it was named itself.
	Preset *Preset `json:"-"`
	// Why is why the account's writer is this model (Assistant.Prefers).
	Why store.ModelReason `json:"-"`
}

// Named is what names the model to a writer: the preset that chose it, else its ID.
func (m Model) Named() string {
	if m.Preset != nil {
		return m.Preset.ID
	}
	return m.ID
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

// defaultModelsTTL bounds how long GET /v1/models is reused when Fits is set and ModelsTTL is 0;
// fleet writes invalidate it immediately via InvalidateModels.
const defaultModelsTTL = 5 * time.Second

func (c *Client) modelsTTL() time.Duration {
	if c.ModelsTTL > 0 {
		return c.ModelsTTL
	}
	if c.Fits != nil {
		return defaultModelsTTL
	}
	return 0
}

// InvalidateModels drops any cached GET /v1/models response, fleet snapshot and LoRA fit basis so
// the next read sees fresh Radiance state immediately after a fleet write.
func (c *Client) InvalidateModels() {
	c.mu.Lock()
	c.modelsCache = nil
	c.modelsAt = time.Time{}
	c.fleetAt = time.Time{}
	c.basis = fitBasis{}
	c.mu.Unlock()
}

func (c *Client) Models(ctx context.Context) (json.RawMessage, error) {
	models, _, err := c.ListModels(ctx)
	return models, err
}

// ListModels is Models, saying too whether the list is partial: beside a separate text server, one
// of the two didn't answer or listed nothing, as one still starting does. A model missing from a
// partial list may only be out of reach, so nothing kept for it may go.
func (c *Client) ListModels(ctx context.Context) (models json.RawMessage, partial bool, err error) {
	ttl := c.modelsTTL()
	if ttl > 0 {
		c.mu.Lock()
		if !c.modelsAt.IsZero() && time.Since(c.modelsAt) < ttl {
			cached, partial := slices.Clone(c.modelsCache), c.modelsPartial
			c.mu.Unlock()
			return cached, partial, nil
		}
		c.mu.Unlock()
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if err := c.json(ctx, http.MethodGet, "/v1/models", nil, &models); err != nil {
		return nil, false, err
	}
	if c.text != nil {
		partial = true
		var textRaw json.RawMessage
		if textErr := c.text.json(ctx, http.MethodGet, "/v1/models", nil, &textRaw); textErr != nil {
			slog.Warn("Studio could not read models from the local text server", "error", textErr)
		} else if merged, whole, mergeErr := mergeModels(models, textRaw); mergeErr == nil {
			models, partial = merged, !whole
		} else {
			slog.Warn("Studio could not merge models from the local text server", "error", mergeErr)
		}
	}
	if ttl > 0 {
		c.mu.Lock()
		c.modelsCache, c.modelsPartial = slices.Clone(models), partial
		c.modelsAt = time.Now()
		c.mu.Unlock()
	}
	return models, partial, nil
}

func isMediaCard(m Model) bool {
	c := m.Capabilities
	return c.Image || c.ImageEdit || c.Video || c.ImageUpscale || c.Mask || c.Audio || c.AudioKind != ""
}

func isTextCard(m Model) bool {
	c := m.Capabilities
	return c.Chat || c.AudioInput || c.Embedding || c.Rerank
}

// mergeModels combines media models from radiance.url with text and embedding models from
// radiance.text-url. Plain OpenAI-compatible text servers that omit Radiance's state or
// capabilities fields are normalised so Studio treats their models as resident chat or embedding models.
// The list is whole when both servers listed something.
func mergeModels(mediaRaw, textRaw json.RawMessage) (models json.RawMessage, whole bool, err error) {
	var mediaEnv, textEnv struct {
		Data []json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(mediaRaw, &mediaEnv); err != nil {
		return nil, false, err
	}
	if err := json.Unmarshal(textRaw, &textEnv); err != nil {
		return nil, false, err
	}
	merged := make([]json.RawMessage, 0, len(mediaEnv.Data)+len(textEnv.Data))
	seen := map[string]bool{}
	for _, entry := range mediaEnv.Data {
		var m Model
		if json.Unmarshal(entry, &m) != nil || m.ID == "" {
			continue
		}
		if isTextCard(m) && !isMediaCard(m) {
			continue
		}
		merged = append(merged, entry)
		seen[m.ID] = true
	}
	for _, entry := range textEnv.Data {
		card, id, ok := normaliseTextCard(entry)
		if !ok || seen[id] {
			continue
		}
		merged = append(merged, card)
		seen[id] = true
	}
	models, err = json.Marshal(struct {
		Object string            `json:"object"`
		Data   []json.RawMessage `json:"data"`
	}{Object: "list", Data: merged})
	return models, len(mediaEnv.Data) > 0 && len(textEnv.Data) > 0, err
}

func normaliseTextCard(entry json.RawMessage) (json.RawMessage, string, bool) {
	var m Model
	var fields map[string]json.RawMessage
	if json.Unmarshal(entry, &m) != nil || json.Unmarshal(entry, &fields) != nil || m.ID == "" || fields == nil {
		return nil, "", false
	}
	if isMediaCard(m) {
		return nil, "", false
	}
	changed := false
	// Plain OpenAI-compatible servers (llama.cpp, vLLM, Ollama) omit Radiance's state and
	// capabilities; default their listed models to resident and infer capabilities.
	if m.State == "" {
		fields["state"] = json.RawMessage(`"resident"`)
		changed = true
		if present(fields["capabilities"]) == nil {
			caps := inferTextCapabilities(m.ID, fields)
			if raw, err := json.Marshal(caps); err == nil {
				fields["capabilities"] = raw
			}
		}
	}
	if m.MaxModelLen == 0 {
		if ctxLen, ok := fields["context_length"]; ok {
			fields["max_model_len"] = ctxLen
			changed = true
		}
	}
	if !changed {
		return entry, m.ID, true
	}
	out, err := json.Marshal(fields)
	if err != nil {
		return nil, "", false
	}
	return out, m.ID, true
}

func inferTextCapabilities(id string, fields map[string]json.RawMessage) map[string]bool {
	var arch struct {
		InputModalities  []string `json:"input_modalities"`
		OutputModalities []string `json:"output_modalities"`
	}
	if raw, ok := fields["architecture"]; ok {
		_ = json.Unmarshal(raw, &arch)
	}
	caps := map[string]bool{}
	if slices.Contains(arch.InputModalities, "image") {
		caps["image"] = true
	}
	if slices.Contains(arch.InputModalities, "file") {
		caps["documents"] = true
	}
	switch {
	case slices.Equal(arch.OutputModalities, []string{"embeddings"}):
		caps["embedding"] = true
	case len(arch.OutputModalities) > 0:
		if slices.Equal(arch.OutputModalities, []string{"text"}) {
			caps["chat"] = true
			caps["tools"] = true
		}
	case strings.Contains(strings.ToLower(id), "embed"):
		caps["embedding"] = true
	default:
		caps["chat"] = true
		caps["tools"] = true
	}
	return caps
}

func (c *Client) Catalogue(ctx context.Context, db *store.Store, account store.Account) ([]Model, error) {
	raw, err := c.Models(ctx)
	if err != nil {
		return nil, err
	}
	var envelope struct{ Data []json.RawMessage }
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return nil, err
	}
	if envelope.Data == nil {
		return nil, fmt.Errorf("Radiance returned no model catalogue")
	}
	var restricted *store.Restricted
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
	// A pool's members share its restriction.
	poolOf := map[string]string{}
	for _, card := range envelope.Data {
		var pool struct {
			ID   string   `json:"id"`
			Pool []string `json:"pool"`
		}
		_ = json.Unmarshal(card, &pool)
		for _, member := range pool.Pool {
			poolOf[member] = pool.ID
		}
	}
	seen, seenPixels := map[string]json.RawMessage{}, map[string]int{}
	models := []Model{}
	for _, card := range envelope.Data {
		var model Model
		var fields map[string]json.RawMessage
		// An alias (chat/<id>), virtual name or adapter runs on its parent, which is listed itself.
		if json.Unmarshal(card, &model) != nil || json.Unmarshal(card, &fields) != nil || model.ID == "" || model.Parent != "" {
			continue
		}
		pool, member := poolOf[model.ID]
		model.Member, model.Card = member, card
		switch capabilities, recalled := recallCaps(model.State, fields["capabilities"], known[model.ID]); {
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
	fields["capabilities"] = stored
	card, err := json.Marshal(fields)
	if err != nil || json.Unmarshal(stored, &m.Capabilities) != nil {
		return false
	}
	m.Card = card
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

// CloudFamily is the family every cloud generation model is in: each is a grok-imagine- model.
const CloudFamily = "grok-imagine"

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
// family (FamilyOf), the Grok Imagine models' family, or its own ID when it has neither, then for a
// model Radiance doesn't list, as another cloud model is, the family its ID names (CloudFamilyOf).
func Kin(models []Model, id string) []string {
	if strings.HasPrefix(id, CloudFamily+"-") {
		return []string{CloudFamily}
	}
	if family := FamilyOf(models, id); family != "" {
		return []string{family}
	}
	kin := []string{id}
	if named := CloudFamilyOf(id); named != "" && named != id && !slices.ContainsFunc(models, func(m Model) bool { return m.ID == id }) {
		kin = append(kin, named)
	}
	return kin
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

// NoLoRAs says whether a model's card says it applies no adapters, as one opened without them does;
// Radiance refuses to list adapters for it.
func (m Model) NoLoRAs() bool {
	return m.Capabilities.LoRAs != nil && !*m.Capabilities.LoRAs
}

// LoRAs lists the adapters a model takes: of Radiance's shared folder, those whose base_model
// its card's lora_base_models names, and none for a model whose card says it applies none. Radiance loads a cold model before it can answer, so the call waits up to loadWait.
func (c *Client) LoRAs(ctx context.Context, model string) (json.RawMessage, error) {
	ctx, cancel := context.WithTimeout(context.WithValue(ctx, patientKey{}, true), loadWait)
	defer cancel()
	card, err := c.card(ctx, model)
	if err != nil {
		return nil, err
	}
	list := struct {
		Object string            `json:"object"`
		Data   []json.RawMessage `json:"data"`
	}{Object: "list", Data: []json.RawMessage{}}
	if card.NoLoRAs() {
		return json.Marshal(list)
	}
	if err := c.json(ctx, http.MethodGet, "/v1/loras?model="+url.QueryEscape(model), nil, &list); err != nil {
		return nil, err
	}
	bases := card.Metadata.LoRABaseModels
	refused := c.refused(ctx)
	list.Data = slices.DeleteFunc(list.Data, func(adapter json.RawMessage) bool {
		var a struct {
			ID       string `json:"id"`
			Metadata struct {
				BaseModel string `json:"base_model"`
			} `json:"metadata"`
		}
		_ = json.Unmarshal(adapter, &a)
		return !slices.ContainsFunc(bases, func(taken string) bool { return BaseSuits(a.Metadata.BaseModel, taken) }) || refused[model][a.ID]
	})
	return json.Marshal(list)
}

// LoRANames are the IDs of the adapters LoRAs lists for a model.
func (c *Client) LoRANames(ctx context.Context, model string) ([]string, error) {
	raw, err := c.LoRAs(ctx, model)
	if err != nil {
		return nil, err
	}
	var list struct{ Data []struct{ ID string } }
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil, err
	}
	names := make([]string, len(list.Data))
	for i, adapter := range list.Data {
		names[i] = adapter.ID
	}
	return names, nil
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

// LoRAFits reports whether adapters apply to a model together, each exactly within its adapter
// slots: their ranks must sum within the card's max_lora_rank, which needs no open model, and
// Radiance's /v1/loras/validate must accept them on the open model, which is never opened just to
// ask. known is false while neither can say. What Radiance says is kept in Fits, for the model
// open or closed, until its build or the model's adapter slots change. The card's default adapters
// count among them, as Studio sends them with a request's own.
func (c *Client) LoRAFits(ctx context.Context, model string, names ...string) (fits, known bool) {
	return c.loraFits(ctx, model, names, true)
}

// KeptLoRAFit reports whether Radiance has said the adapters apply to the model together, as
// LoRAFits kept it, without asking Radiance.
func (c *Client) KeptLoRAFit(ctx context.Context, model string, names ...string) bool {
	fits, _ := c.loraFits(ctx, model, names, false)
	return fits
}

func (c *Client) loraFits(ctx context.Context, model string, names []string, ask bool) (fits, known bool) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	if card, err := c.card(ctx, model); err == nil {
		names = withDefaults(card, names)
	}
	basis, err := c.fitBasis(ctx)
	if err != nil {
		return false, false
	}
	stamp, joined := basis.stamps[model], strings.Join(names, "\x00")
	if c.Fits != nil {
		if fits, known, err := c.Fits.LoRAFit(ctx, model, joined, stamp); err != nil || known {
			return fits, known
		}
	}
	if !ask {
		return false, false
	}
	if c.ranksExceed(ctx, model, names) {
		return false, true
	}
	if !basis.open[model] {
		return false, false
	}
	loras := make([]map[string]string, len(names))
	for i, name := range names {
		loras[i] = map[string]string{"name": name}
	}
	payload, _ := json.Marshal(map[string]any{"model": model, "loras": loras})
	var answer struct{}
	err = c.json(ctx, http.MethodPost, "/v1/loras/validate", payload, &answer)
	if err == nil {
		fits = true
	} else if refusal, ok := errors.AsType[*HTTPError](err); !ok || !slices.Contains([]int{400, 404, 501}, refusal.Status) {
		// Radiance refuses an adapter the model can't apply, or a combination its slots would truncate,
		// with 400 or 404, and any adapter on a model without adapter slots with 501.
		return false, false
	}
	if c.Fits != nil {
		if err := c.Fits.SaveLoRAFit(ctx, model, joined, stamp, fits); err != nil {
			slog.Warn("Studio could not keep what Radiance said of a model's LoRAs", "model", model, "error", err)
		}
	}
	return fits, true
}

// withDefaults puts a card's default adapters before names, as Studio sends them with a request's own.
func withDefaults(card Model, names []string) []string {
	for _, d := range card.DefaultLoRAs() {
		if !slices.Contains(names, d.Name) {
			names = append([]string{d.Name}, names...)
		}
	}
	return names
}

// refused are, by model, the adapters Radiance has said the model doesn't apply alone (beside its
// card's defaults), under its build and the model's card now, as LoRAFits kept it.
func (c *Client) refused(ctx context.Context) map[string]map[string]bool {
	out := map[string]map[string]bool{}
	for _, f := range c.keptAlone(ctx) {
		if !f.fits {
			if out[f.model] == nil {
				out[f.model] = map[string]bool{}
			}
			out[f.model][f.name] = true
		}
	}
	return out
}

// UnloadableLoRAs are the adapters Radiance has refused alone on every model it was asked about.
func (c *Client) UnloadableLoRAs(ctx context.Context) map[string]bool {
	out, loads := map[string]bool{}, map[string]bool{}
	for _, f := range c.keptAlone(ctx) {
		if f.fits {
			loads[f.name] = true
		} else {
			out[f.name] = true
		}
	}
	for name := range loads {
		delete(out, name)
	}
	return out
}

type aloneFit struct {
	model, name string
	fits        bool
}

// keptAlone are LoRAFits' kept answers of single adapters under each model's stamp now.
func (c *Client) keptAlone(ctx context.Context) []aloneFit {
	if c.Fits == nil {
		return nil
	}
	basis, err := c.fitBasis(ctx)
	if err != nil {
		return nil
	}
	kept, err := c.Fits.KeptLoRAFits(ctx)
	if err != nil {
		return nil
	}
	raw, err := c.Models(ctx)
	if err != nil {
		return nil
	}
	var cards struct{ Data []Model }
	if err := json.Unmarshal(raw, &cards); err != nil {
		return nil
	}
	var out []aloneFit
	for _, f := range kept {
		i := slices.IndexFunc(cards.Data, func(m Model) bool { return m.ID == f.Model })
		if i < 0 || f.Stamp != basis.stamps[f.Model] {
			continue
		}
		names := strings.Split(f.LoRAs, "\x00")
		name := names[len(names)-1]
		if slices.Equal(withDefaults(cards.Data[i], []string{name}), names) {
			out = append(out, aloneFit{f.Model, name, f.Fits})
		}
	}
	return out
}

// KnownLoRAs are the adapters Radiance has said a model applies alone, under its build and the
// model's card now, without asking it again.
func (c *Client) KnownLoRAs(ctx context.Context, model string) []string {
	basis, err := c.fitBasis(ctx)
	if err != nil || c.Fits == nil {
		return nil
	}
	names, err := c.Fits.FittingLoRAs(ctx, model, basis.stamps[model])
	if err != nil {
		return nil
	}
	return names
}

// Open reports whether a model is open in Radiance, where asking about its adapters costs nothing.
func (c *Client) Open(ctx context.Context, model string) bool {
	basis, err := c.fitBasis(ctx)
	return err == nil && basis.open[model]
}

// fitBasis is Radiance's build and cards as LoRAFits reads them: each model's stamp, its build
// and its card's adapter slots, and which models are open. The rest of a card is left out of the
// stamp because an open model's card differs from its closed one. Radiance forgets a model's
// capabilities when it restarts until the model opens again, so a card stating none takes the
// adapter slots Radiance last listed, as the catalogue does. One read serves a pass's answers
// for fitFresh.
type fitBasis struct {
	read   time.Time
	stamps map[string]string
	open   map[string]bool
}

const fitFresh = 30 * time.Second

func (c *Client) fitBasis(ctx context.Context) (fitBasis, error) {
	c.mu.Lock()
	basis := c.basis
	c.mu.Unlock()
	if time.Since(basis.read) < fitFresh {
		return basis, nil
	}
	version, err := c.Version(ctx)
	if err != nil {
		return basis, err
	}
	raw, err := c.Models(ctx)
	if err != nil {
		return basis, err
	}
	var cards struct {
		Data []struct {
			ID           string          `json:"id"`
			State        string          `json:"state"`
			Capabilities json.RawMessage `json:"capabilities"`
			Metadata     struct {
				LoRABaseModels []string `json:"lora_base_models"`
			} `json:"metadata"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &cards); err != nil {
		return basis, err
	}
	var listed map[string]json.RawMessage
	if c.Fits != nil {
		if listed, err = c.Fits.ModelCapabilities(ctx); err != nil {
			return basis, err
		}
	}
	basis = fitBasis{read: time.Now(), stamps: map[string]string{}, open: map[string]bool{}}
	for _, card := range cards.Data {
		if caps, _ := recallCaps(card.State, card.Capabilities, listed[card.ID]); caps != nil {
			card.Capabilities = caps
		}
		var adapters struct {
			MaxLoRAs    int `json:"max_loras"`
			MaxLoRARank int `json:"max_lora_rank"`
		}
		_ = json.Unmarshal(card.Capabilities, &adapters)
		slots, _ := json.Marshal([]any{version, adapters.MaxLoRAs, adapters.MaxLoRARank, card.Metadata.LoRABaseModels})
		sum := sha256.Sum256(slots)
		basis.stamps[card.ID], basis.open[card.ID] = hex.EncodeToString(sum[:]), card.State == "resident"
	}
	c.mu.Lock()
	c.basis = basis
	c.mu.Unlock()
	return basis, nil
}

// ranksExceed reports whether adapters' ranks, as Radiance lists them without opening the model,
// sum past the rank its card says its adapter slots hold; false where the card or list doesn't say.
func (c *Client) ranksExceed(ctx context.Context, model string, names []string) bool {
	card, err := c.card(ctx, model)
	if err != nil || card.Capabilities.MaxLoRARank <= 0 || card.NoLoRAs() {
		return false
	}
	var list struct {
		Data []struct {
			ID   string `json:"id"`
			Rank int    `json:"rank"`
		} `json:"data"`
	}
	if c.json(ctx, http.MethodGet, "/v1/loras?model="+url.QueryEscape(model), nil, &list) != nil {
		return false
	}
	sum := 0
	for _, name := range names {
		for _, adapter := range list.Data {
			if adapter.ID == name {
				sum += adapter.Rank
			}
		}
	}
	return sum > card.Capabilities.MaxLoRARank
}

// recallCaps is a card's capabilities, or those Radiance last listed where recalled: it forgets a
// model's when it restarts until the model opens again, listing none or only its kind ({"chat":true}).
func recallCaps(state string, live, stored json.RawMessage) (caps json.RawMessage, recalled bool) {
	caps = present(live)
	if stored != nil && (caps == nil || state != "resident" && fewer(caps, stored)) {
		return stored, true
	}
	return caps, false
}

// card is a model's card as Radiance lists it, empty where it isn't listed.
func (c *Client) card(ctx context.Context, model string) (Model, error) {
	raw, err := c.Models(ctx)
	if err != nil {
		return Model{}, err
	}
	var cards struct{ Data []json.RawMessage }
	if err := json.Unmarshal(raw, &cards); err != nil {
		return Model{}, err
	}
	for _, entry := range cards.Data {
		var m Model
		var fields map[string]json.RawMessage
		if json.Unmarshal(entry, &m) != nil || json.Unmarshal(entry, &fields) != nil || m.ID != model {
			continue
		}
		m.Card = entry
		if c.Fits != nil {
			if listed, err := c.Fits.ModelCapabilities(ctx); err == nil {
				if caps, recalled := recallCaps(m.State, fields["capabilities"], listed[m.ID]); recalled {
					m.Recall(caps)
				}
			}
		}
		return m, nil
	}
	return Model{}, nil
}
