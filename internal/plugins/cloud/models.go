package cloud

import (
	"context"
	"slices"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
)

// gatewayModels keeps a gateway's models with the context length it lists,
// each reading images or files when the gateway lists them among its input modalities, chatting
// when it lists text as its only output or lists none (the gateway lists Studio only chat models), reasoning
// when it takes a reasoning parameter, embedding when it reads text and writes only embeddings and
// answering in a JSON object when it takes response_format.
// The first request waits for the list; later ones get the kept list at once, which refreshes in
// the background once it is a minute old.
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

// health asks the gateway for its models now, whatever list is kept.
func (m *gatewayModels) health(ctx context.Context) error {
	_, err := m.fetch(ctx)
	return err
}

func (m *gatewayModels) fetch(ctx context.Context) ([]radiance.Model, error) {
	var result struct {
		Data []struct {
			ID            string
			ContextLength int      `json:"context_length"`
			Parameters    []string `json:"supported_parameters"`
			Architecture  struct {
				InputModalities  []string `json:"input_modalities"`
				OutputModalities []string `json:"output_modalities"`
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
		models[i].Capabilities.Documents = slices.Contains(listed.Architecture.InputModalities, "file")
		models[i].Capabilities.Reasoning = slices.ContainsFunc(listed.Parameters, func(p string) bool {
			return p == "reasoning" || p == "reasoning_effort" || p == "include_reasoning"
		})
		models[i].Capabilities.Grammar = slices.Contains(listed.Parameters, "response_format")
		out := listed.Architecture.OutputModalities
		models[i].Capabilities.Embedding = slices.Equal(out, []string{"embeddings"}) && slices.Contains(listed.Architecture.InputModalities, "text")
		models[i].Capabilities.Chat = len(out) == 0 || slices.Equal(out, []string{"text"})
	}
	m.models, m.at = models, time.Now()
	return models, nil
}
