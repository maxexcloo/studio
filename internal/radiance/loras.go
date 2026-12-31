package radiance

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"

	"github.com/maxexcloo/studio/internal/modelnames"
)

// NoLoRAs says whether a model's card says it applies no adapters, as one opened without them does;
// Radiance refuses to list adapters for it.
func (m Model) NoLoRAs() bool {
	return m.Capabilities.LoRAs != nil && !*m.Capabilities.LoRAs
}

// MayTakeBase reports whether a model with these capabilities could run a LoRA made for base, as
// far as what each makes says: one for images never runs on a model that makes only videos, nor
// one for videos on a model that makes only images.
func (c Capabilities) MayTakeBase(base string) bool {
	if c.Image == c.Video {
		return true
	}
	kind := modelnames.BaseKind(base)
	return kind == "" || (kind == "image") == c.Image
}

// LoRAs lists the adapters a model takes: of Radiance's shared folder, those whose base_model
// its card's lora_base_models names and that isn't for the other of images and videos, and none for
// a model whose card says it applies none. Radiance loads a cold model before it can answer, so the
// call waits up to LoadWait.
func (c *Client) LoRAs(ctx context.Context, model string) (json.RawMessage, error) {
	ctx, cancel := context.WithTimeout(context.WithValue(ctx, patientKey{}, true), LoadWait)
	defer cancel()
	card, err := c.Card(ctx, model)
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
		base := a.Metadata.BaseModel
		return refused[model][a.ID] || !card.Capabilities.MayTakeBase(base) ||
			!slices.ContainsFunc(bases, func(taken string) bool { return modelnames.BaseSuits(base, taken) })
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
