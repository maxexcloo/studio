package cloud

import (
	"context"
	"slices"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
)

// gatewayModels keeps a gateway's models, each reading images when the gateway lists image among
// its input modalities and with the context length it lists. The first request waits for the list; later ones get the kept list at once,
// which refreshes in the background once it is a minute old.
type gatewayModels struct {
	client     *remote.Client
	mu         sync.Mutex
	models     []radiance.Model
	at         time.Time
	refreshing bool
}

func (m *gatewayModels) list(ctx context.Context) ([]radiance.Model, error) {
	m.mu.Lock()
	if m.at.IsZero() {
		m.mu.Unlock()
		return m.fetch(ctx)
	}
	models := m.models
	if time.Since(m.at) >= time.Minute && !m.refreshing {
		m.refreshing = true
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
			defer cancel()
			// A failed refresh keeps the old list and tries again on the next request.
			_, _ = m.fetch(ctx)
		}()
	}
	m.mu.Unlock()
	return models, nil
}

func (m *gatewayModels) fetch(ctx context.Context) ([]radiance.Model, error) {
	var result struct {
		Data []struct {
			ID            string
			ContextLength int `json:"context_length"`
			Architecture  struct {
				InputModalities []string `json:"input_modalities"`
			}
		}
	}
	err := m.client.JSON(ctx, "GET", "/v1/models", nil, &result)
	m.mu.Lock()
	defer m.mu.Unlock()
	m.refreshing = false
	if err != nil {
		return nil, err
	}
	models := make([]radiance.Model, len(result.Data))
	for i, listed := range result.Data {
		models[i].ID, models[i].MaxModelLen = listed.ID, listed.ContextLength
		models[i].Capabilities.ImageInput = slices.Contains(listed.Architecture.InputModalities, "image")
	}
	m.models, m.at = models, time.Now()
	return models, nil
}
