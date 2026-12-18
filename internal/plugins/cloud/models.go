package cloud

import (
	"cmp"
	"context"
	"log/slog"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
)

// gatewayModels keeps a gateway's models with the display name, maker and context length it lists,
// each reading images or files when the gateway lists them among its input modalities, chatting
// when it lists text as its only output (or lists none and its ID names no other kind), reasoning
// when it takes a reasoning parameter and answering in a JSON object when it takes response_format.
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

// notChat matches the IDs of speech, transcription, realtime, embedding, image and video generation,
// moderation and search models. It is the only signal for an entry stating no output modalities,
// since the gateway's listing carries no mode; it goes once the listing does.
var notChat = regexp.MustCompile(`(?i)tts|transcri|realtime|embed|image|imagine|video|veo|sora|seedance|seedream|nano-banana|moderation|whisper|speech|audio|rerank|search-api`)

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
	first, unstated, guessed := m.at.IsZero(), 0, []string{}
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
			unstated++
			models[i].Capabilities.Chat = !notChat.MatchString(listed.ID)
			if !models[i].Capabilities.Chat {
				guessed = append(guessed, listed.ID)
			}
		}
	}
	if first {
		slog.Info("Cloud gateway listed its models", "listed", len(models), "without_output_modalities", unstated,
			"left_out_by_id", len(guessed), "ids", strings.Join(guessed, " "))
	}
	m.models, m.at = models, time.Now()
	return models, nil
}
