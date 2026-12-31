package radiance

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
)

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
	if card, err := c.Card(ctx, model); err == nil {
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
	listed, err := c.listed(ctx)
	if err != nil {
		return nil
	}
	cards, err := listed.read()
	if err != nil {
		return nil
	}
	var out []aloneFit
	for _, f := range kept {
		i := slices.IndexFunc(cards.models, func(m listedCard) bool { return m.ID == f.Model })
		if i < 0 || f.Stamp != basis.stamps[f.Model] {
			continue
		}
		names := strings.Split(f.LoRAs, "\x00")
		name := names[len(names)-1]
		if slices.Equal(withDefaults(cards.models[i].Model, []string{name}), names) {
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
	card, err := c.Card(ctx, model)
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
