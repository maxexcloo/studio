package radiance

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

type Model struct {
	ID string `json:"id"`
	// State is the model's place in Radiance's router: cold, loading, resident, closing, failed or parked.
	State        string `json:"state"`
	Capabilities struct {
		Image           bool     `json:"image_generation"`
		ImageEdit       bool     `json:"image_edit"`
		Video           bool     `json:"video_generation"`
		VideoMaxRefs    int      `json:"video_max_ref_images"`
		VideoMaxText    int      `json:"video_max_text"`
		VideoSamplers   []string `json:"video_samplers"`
		VideoAudioShift *float64 `json:"video_audio_shift"`
		Chat            bool     `json:"chat"`
		Tools           bool     `json:"tools"`
		Embedding       bool     `json:"embedding"`
		Rerank          bool     `json:"rerank"`
	} `json:"capabilities"`
	Card json.RawMessage `json:"-"`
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
	models := []Model{}
	for _, card := range envelope.Data {
		var model Model
		if json.Unmarshal(card, &model) == nil && model.ID != "" && account.AllowsModel(model.ID) && !restricted[model.ID] {
			model.Card = card
			models = append(models, model)
		}
	}
	return models, nil
}

func (c *Client) LoRAs(ctx context.Context, model string) (json.RawMessage, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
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
	return out, err
}
