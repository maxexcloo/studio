package radiance

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store"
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
	// Parent is the base an adapter (base:adapter) or virtual name runs on.
	Parent       string `json:"parent"`
	Capabilities struct {
		Image     bool `json:"image_generation"`
		ImageEdit bool `json:"image_edit"`
		// ImageMask says whether an edit model's edits take a mask, which instruction edits don't;
		// nil while Radiance's card does not say, when the image limits below are 0.
		ImageMask *bool `json:"image_edit_mask"`
		// ImageMaxRefs is how many pictures an edit takes; ImageMaxPixels and ImageSizeMultiple
		// bound the size an image model makes.
		ImageMaxRefs      int `json:"image_max_ref_images"`
		ImageMaxPixels    int `json:"image_max_output_pixels"`
		ImageSizeMultiple int `json:"image_size_multiple"`
		// ImageTransparent says whether an image model makes a transparent background; false
		// while the card doesn't say.
		ImageTransparent bool `json:"image_transparent"`
		// ImageNegative says whether an image model applies a negative prompt, nil while the card
		// doesn't say. ImageGuidance is its default guidance, omitted for an unguided model;
		// ImageFixedSteps is the only step count a distilled model takes, else ImageDefaultSteps
		// its default.
		ImageNegative     *bool    `json:"image_negative_prompt"`
		ImageGuidance     *float64 `json:"image_default_guidance"`
		ImageFixedSteps   int      `json:"image_fixed_steps"`
		ImageDefaultSteps int      `json:"image_default_steps"`
		Video             bool     `json:"video_generation"`
		VideoMaxRefs      int      `json:"video_max_ref_images"`
		// VideoImageCond says whether a video model starts from a picture (input_reference);
		// nil while Radiance's card does not say.
		VideoImageCond *bool `json:"video_image_cond"`
		// VideoKeyframes says whether a video model reads first_frame and last_frame file parts;
		// nil while Radiance's card does not say.
		VideoKeyframes *bool `json:"video_keyframes"`
		// A video model makes VideoMinFrames to VideoMaxFrames frames in steps of VideoFrameStep, at
		// VideoFPSNum/VideoFPSDen frames a second; all 0 while Radiance's card does not say.
		VideoMinFrames  int      `json:"video_min_frames"`
		VideoMaxFrames  int      `json:"video_max_frames"`
		VideoFrameStep  int      `json:"video_frame_step"`
		VideoFPSNum     int      `json:"video_fps_num"`
		VideoFPSDen     int      `json:"video_fps_den"`
		VideoMaxText    int      `json:"video_max_text"`
		VideoSamplers   []string `json:"video_samplers"`
		VideoAudioShift *float64 `json:"video_audio_shift"`
		Chat            bool     `json:"chat"`
		// ImageInput is a chat model that reads images.
		ImageInput bool `json:"image"`
		Tools      bool `json:"tools"`
		Embedding  bool `json:"embedding"`
		Rerank     bool `json:"rerank"`
		// ImageUpscale is a model that upscales stills on /v1/images/edits, restoring at one of
		// UpscaleScales and making at most UpscaleMaxPixels, unbounded at 0. One whose
		// UpscaleMaxFrames is over 1 also upscales clips of up to that many frames on /v1/videos,
		// making each side at most UpscaleMaxClipSide and a multiple of UpscaleClipMultiple.
		ImageUpscale        bool  `json:"image_upscale"`
		UpscaleScales       []int `json:"upscale_scales"`
		UpscaleMaxPixels    int   `json:"upscale_max_output_pixels"`
		UpscaleMaxFrames    int   `json:"upscale_max_frames"`
		UpscaleMaxClipSide  int   `json:"upscale_max_clip_side"`
		UpscaleClipMultiple int   `json:"upscale_clip_size_multiple"`
		// LoRAs says whether a generation model applies LoRAs; nil while the card doesn't say.
		LoRAs *bool `json:"loras"`
	} `json:"capabilities"`
	Card json.RawMessage `json:"-"`
	// Family is the model family its Library entry names; Radiance's card states none.
	Family string `json:"-"`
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
	restricted := map[string]bool{}
	if !account.Access.Features["uncensoredModels"] {
		restricted, err = db.RestrictedModels(ctx)
		if err != nil {
			return nil, err
		}
	}
	known, err := db.KnownModels(ctx)
	if err != nil {
		return nil, err
	}
	type listed struct {
		model  Model
		fields map[string]json.RawMessage
	}
	cards := []listed{}
	own := map[string]json.RawMessage{}
	for _, card := range envelope.Data {
		var each listed
		if json.Unmarshal(card, &each.model) != nil || json.Unmarshal(card, &each.fields) != nil || each.model.ID == "" {
			continue
		}
		each.model.Card = card
		own[each.model.ID] = present(each.fields["capabilities"])
		cards = append(cards, each)
	}
	seen := map[string]json.RawMessage{}
	models := []Model{}
	for _, each := range cards {
		model, fields := each.model, each.fields
		// An alias (chat/<id>) or virtual name serves the model it routes to, so it takes that
		// model's capabilities while its own card lists none; an adapter (base:adapter) does not.
		var target struct {
			RoutesTo string `json:"routes_to"`
			Parent   string `json:"parent"`
		}
		_ = json.Unmarshal(model.Card, &target)
		if !strings.Contains(model.ID, ":") {
			target.RoutesTo = cmp.Or(target.RoutesTo, target.Parent)
		}
		if capabilities := own[target.RoutesTo]; own[model.ID] == nil && capabilities != nil {
			fields["capabilities"] = capabilities
			card, err := json.Marshal(fields)
			if err != nil {
				return nil, err
			}
			if err := json.Unmarshal(capabilities, &model.Capabilities); err != nil {
				return nil, err
			}
			model.Card = card
		}
		if capabilities := present(fields["capabilities"]); capabilities != nil && !bytes.Equal(capabilities, known[model.ID].Capabilities) {
			seen[model.ID] = capabilities
		}
		if account.AllowsModel(model.ID) && !restricted[model.ID] {
			model.Family = known[model.ID].Family
			models = append(models, model)
		}
	}
	if len(seen) > 0 {
		if err := db.SaveModelCapabilities(ctx, seen); err != nil {
			return nil, err
		}
	}
	return models, nil
}

// Stated reports whether the model's card lists capabilities, which Radiance learns of a model
// only once it has opened.
func (m Model) Stated() bool {
	var card struct {
		Capabilities json.RawMessage `json:"capabilities"`
	}
	return json.Unmarshal(m.Card, &card) == nil && present(card.Capabilities) != nil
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

// present compacts a card's capabilities object, or returns nil when the card states none.
func present(raw json.RawMessage) json.RawMessage {
	var out bytes.Buffer
	if json.Compact(&out, raw) != nil || out.String() == "null" || out.String() == "{}" {
		return nil
	}
	return out.Bytes()
}

// LoRAs lists a model's adapters. Radiance loads a cold model before it can answer, so the call
// waits up to LoadWait.
func (c *Client) LoRAs(ctx context.Context, model string) (json.RawMessage, error) {
	ctx, cancel := context.WithTimeout(context.WithValue(ctx, patientKey{}, true), LoadWait)
	defer cancel()
	var out json.RawMessage
	err := c.json(ctx, http.MethodGet, "/v1/loras?model="+url.QueryEscape(model), nil, &out)
	return out, err
}

func (c *Client) ValidateLoRAs(ctx context.Context, body []byte) (json.RawMessage, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	var out json.RawMessage
	err := c.json(ctx, http.MethodPost, "/v1/loras/validate", body, &out)
	// Radiance checks adapters only against a loaded model (409 model_not_open); the job checks
	// them when it runs, so a model not loaded yet leaves them unchecked.
	var refused *HTTPError
	if errors.As(err, &refused) && refused.Status == http.StatusConflict {
		return json.RawMessage(`{"compatibility":"unchecked"}`), nil
	}
	return out, err
}
