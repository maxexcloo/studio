package cloud

import (
	"cmp"
	"context"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
)

// gatewayModels keeps a gateway's models with the display name, maker and context length it lists,
// each reading images or files when the gateway lists them among its input modalities, chatting
// when it lists text as its only output, reasoning when it takes a reasoning parameter and answering
// in a JSON object when it takes response_format. The first request waits for the list; later ones
// get the kept list at once, which refreshes in the background once it is a minute old.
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
			ID   string
			Name string
			// Bifrost's name from its datasheet's base model.
			NormalizedName string   `json:"normalized_name"`
			OwnedBy        string   `json:"owned_by"`
			ContextLength  int      `json:"context_length"`
			Parameters     []string `json:"supported_parameters"`
			Architecture   struct {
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
	first, unstated := m.at.IsZero(), []string{}
	models := make([]radiance.Model, len(result.Data))
	for i, listed := range result.Data {
		models[i].ID, models[i].MaxModelLen, models[i].Owner = listed.ID, listed.ContextLength, listed.OwnedBy
		models[i].Metadata.Name = cmp.Or(listed.NormalizedName, listed.Name)
		models[i].Capabilities.ImageInput = slices.Contains(listed.Architecture.InputModalities, "image")
		models[i].Capabilities.Documents = slices.Contains(listed.Architecture.InputModalities, "file")
		models[i].Capabilities.Reasoning = slices.ContainsFunc(listed.Parameters, func(p string) bool {
			return p == "reasoning" || p == "reasoning_effort" || p == "include_reasoning"
		})
		models[i].Capabilities.Grammar = slices.Contains(listed.Parameters, "response_format")
		out := listed.Architecture.OutputModalities
		models[i].Capabilities.Chat = slices.Equal(out, []string{"text"})
		if len(out) == 0 {
			unstated = append(unstated, listed.ID)
		}
	}
	// An entry stating no output modalities can't chat until the gateway's config states them.
	if first {
		slog.Info("Cloud gateway listed its models", "listed", len(models), "without_output_modalities", len(unstated), "ids", strings.Join(unstated, " "))
	}
	m.models, m.at = models, time.Now()
	return models, nil
}
