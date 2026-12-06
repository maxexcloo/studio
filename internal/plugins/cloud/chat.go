package cloud

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
)

// chatGateway is the OpenAI-compatible gateway serving the cloud chat models assistant-model and
// assistant-vision-model may name.
type chatGateway struct {
	URL string `yaml:"url"`
	Key string `yaml:"api-key-env"`
}

// chat returns the Chat Studio writes with through the gateway, sending the model ID as written.
func (g chatGateway) chat() (func(context.Context, string, []radiance.ChatMessage) (string, error), error) {
	key, err := plugin.Env("chat.api-key-env", g.Key)
	if err != nil {
		return nil, err
	}
	client, err := remote.New(g.URL, key, 90*time.Second)
	if err != nil {
		return nil, fmt.Errorf("chat.url: %w", err)
	}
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
			return "", errors.New("the cloud chat gateway returned no reply")
		}
		return reply.Choices[0].Message.Content, nil
	}, nil
}
