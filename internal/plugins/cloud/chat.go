package cloud

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
)

// chatGateway is the OpenAI-compatible gateway serving the cloud chat models assistant-model,
// assistant-vision-model and Chat conversations may name.
type chatGateway struct {
	URL string `yaml:"url" doc:"The gateway's address." example:"https://text-gateway.example.org"`
	Key string `yaml:"api-key-env" doc:"The environment variable holding its API key." example:"STUDIO_CLOUD_CHAT_API_KEY"`
}

// cloud returns how Studio writes and chats through the gateway, sending model IDs as written.
func (g chatGateway) cloud() (*plugin.Cloud, error) {
	key, err := plugin.Env("chat.api-key-env", g.Key)
	if err != nil {
		return nil, err
	}
	client, err := remote.New(g.URL, key, 90*time.Second)
	if err != nil {
		return nil, fmt.Errorf("chat.url: %w", err)
	}
	listed := &chatModels{client: client}
	// The gateway streams chat completions as Radiance does.
	return &plugin.Cloud{Chat: ask(client), Converse: radiance.New(g.URL, key).Chat, Models: listed.list}, nil
}

func ask(client *remote.Client) func(context.Context, string, []radiance.ChatMessage) (string, error) {
	return func(ctx context.Context, model string, messages []radiance.ChatMessage) (string, error) {
		// Studio asks the cloud only for short structured replies, which need no reasoning first.
		request := map[string]any{"model": model, "messages": radiance.Wire(messages), "reasoning_effort": "none"}
		if tokens := radiance.MaxTokens(ctx); tokens > 0 {
			request["max_tokens"] = tokens
		}
		body, err := json.Marshal(request)
		if err != nil {
			return "", err
		}
		var reply struct {
			Choices []struct{ Message struct{ Content string } }
		}
		if err := client.JSON(ctx, "POST", "/v1/chat/completions", body, &reply); err != nil {
			return "", err
		}
		if len(reply.Choices) == 0 {
			return "", errors.New("The cloud chat gateway returned no reply")
		}
		return reply.Choices[0].Message.Content, nil
	}
}

// chatModels keeps the gateway's cloud chat models for a minute, so opening Chat doesn't ask it
// each time.
type chatModels struct {
	client *remote.Client
	mu     sync.Mutex
	ids    []string
	at     time.Time
}

func (m *chatModels) list(ctx context.Context) ([]string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if time.Since(m.at) < time.Minute {
		return m.ids, nil
	}
	var result struct{ Data []struct{ ID string } }
	if err := m.client.JSON(ctx, "GET", "/v1/models", nil, &result); err != nil {
		return nil, err
	}
	m.ids = []string{}
	for _, model := range result.Data {
		if radiance.CloudModel(model.ID) {
			m.ids = append(m.ids, model.ID)
		}
	}
	slices.Sort(m.ids)
	m.at = time.Now()
	return m.ids, nil
}
