package radiance

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"sync"
	"time"
)

// listing is one GET /v1/models response, read once however many callers want its cards. Nothing in
// it may be changed: a caller copies what it alters.
type listing struct {
	raw json.RawMessage
	// partial says raw lacks a server's models (ListModels).
	partial bool
	read    func() (*cards, error)
}

// cards are a listing's models as their cards state them, aliases included.
type cards struct {
	models []listedCard
	// poolOf is the pool that lists each member.
	poolOf map[string]string
}

type listedCard struct {
	Model
	// capabilities are the card's as it states them, compacted; nil where it states none.
	capabilities json.RawMessage
}

func newListing(raw json.RawMessage, partial bool) *listing {
	return &listing{raw: raw, partial: partial, read: sync.OnceValues(func() (*cards, error) { return readCards(raw) })}
}

func readCards(raw json.RawMessage) (*cards, error) {
	var envelope struct{ Data []json.RawMessage }
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return nil, err
	}
	if envelope.Data == nil {
		return nil, fmt.Errorf("Radiance returned no model catalogue")
	}
	out := &cards{models: make([]listedCard, 0, len(envelope.Data)), poolOf: map[string]string{}}
	for _, entry := range envelope.Data {
		var pool struct {
			ID   string   `json:"id"`
			Pool []string `json:"pool"`
		}
		_ = json.Unmarshal(entry, &pool)
		for _, member := range pool.Pool {
			out.poolOf[member] = pool.ID
		}
		var card listedCard
		var fields map[string]json.RawMessage
		if json.Unmarshal(entry, &card.Model) != nil || json.Unmarshal(entry, &fields) != nil || card.ID == "" {
			continue
		}
		card.Card, card.capabilities = entry, present(fields["capabilities"])
		out.models = append(out.models, card)
	}
	return out, nil
}

// listed is Radiance's list of models, kept for modelsTTL. Callers that find it out of date share one
// request for the next.
func (c *Client) listed(ctx context.Context) (*listing, error) {
	ttl := c.modelsTTL()
	if ttl <= 0 {
		return c.fetchModels(ctx)
	}
	c.mu.Lock()
	writes := c.modelsWrites
	c.mu.Unlock()
	kept := func() (*listing, bool) {
		c.mu.Lock()
		defer c.mu.Unlock()
		return c.models, c.modelsWrites == writes && c.models != nil && time.Since(c.modelsAt) < ttl
	}
	return shared(ctx, c, fmt.Sprintf("models %d", writes), kept, func(ctx context.Context) (*listing, error) {
		found, err := c.fetchModels(ctx)
		if err != nil {
			return nil, err
		}
		c.mu.Lock()
		defer c.mu.Unlock()
		// A list asked for before a fleet write may not show it.
		if c.modelsWrites == writes {
			c.models, c.modelsAt = found, time.Now()
		}
		return found, nil
	})
}

// shared is what is kept while that is fresh, else one read for every caller asking for the same key at once.
// It outlives a caller that leaves, as others may be waiting on it; read bounds its own time.
func shared[T any](ctx context.Context, c *Client, key string, kept func() (T, bool), read func(context.Context) (T, error)) (T, error) {
	var none T
	if found, fresh := kept(); fresh {
		return found, nil
	}
	answered := c.reads.DoChan(key, func() (any, error) {
		// Another read may have ended between the look above and this one starting.
		if found, fresh := kept(); fresh {
			return found, nil
		}
		return read(context.WithoutCancel(ctx))
	})
	select {
	case <-ctx.Done():
		return none, ctx.Err()
	case result := <-answered:
		if result.Err != nil {
			return none, result.Err
		}
		return result.Val.(T), nil
	}
}

func (c *Client) fetchModels(ctx context.Context) (*listing, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	var models json.RawMessage
	if err := c.json(ctx, http.MethodGet, "/v1/models", nil, &models); err != nil {
		return nil, err
	}
	partial := false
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
	return newListing(models, partial), nil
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
	c.models = nil
	c.modelsWrites++
	c.fleetAt = time.Time{}
	c.fleetWrites++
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
	listed, err := c.listed(ctx)
	if err != nil {
		return nil, false, err
	}
	return slices.Clone(listed.raw), listed.partial, nil
}
