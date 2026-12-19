package cloud

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
)

// chatGateway is the OpenAI-compatible gateway serving the cloud chat models assistant-model,
// assistant-vision-model and Chat conversations may name: its cloud/ aliases, and every other chat
// model it lists, which Studio names "cloud/<provider>/<model>".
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
	listed := &gatewayModels{client: client}
	models := func(ctx context.Context) ([]radiance.Model, error) {
		all, err := listed.list(ctx)
		if err != nil {
			return nil, err
		}
		chat := []radiance.Model{}
		for _, m := range all {
			// Studio lists Radiance's own models itself, so the gateway's local providers are left out.
			provider, _, _ := strings.Cut(m.ID, "/")
			if !m.Capabilities.Chat || provider == "local" || provider == "local-images" {
				continue
			}
			if !radiance.CloudModel(m.ID) {
				m.ID = "cloud/" + m.ID
			}
			m.Capabilities.Tools = true
			chat = append(chat, m)
		}
		slices.SortFunc(chat, func(a, b radiance.Model) int { return strings.Compare(a.ID, b.ID) })
		// A dated snapshot is left out when its provider lists the model undated too.
		ids := map[string]bool{}
		for _, m := range chat {
			ids[m.ID] = true
		}
		return slices.DeleteFunc(chat, func(m radiance.Model) bool {
			undated := snapshot.ReplaceAllString(m.ID, "")
			return undated != m.ID && ids[undated]
		}), nil
	}
	// The gateway streams chat completions as Radiance does.
	gateway := radiance.NewGateway(g.URL, key)
	converse := func(ctx context.Context, model string, messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string)) (radiance.ChatMessage, error) {
		return gateway.Chat(ctx, radiance.GatewayModel(model), messages, tools, delta)
	}
	return &plugin.Cloud{Chat: ask(client, listed), Converse: converse, Models: models}, nil
}

// snapshot matches the date ending a model ID: 2025-04-14, 20250414 or 0414.
var snapshot = regexp.MustCompile(`-(\d{4}-\d{2}-\d{2}|\d{8}|\d{4})$`)

func ask(client *remote.Client, listed *gatewayModels) func(context.Context, string, []radiance.ChatMessage) (string, error) {
	return func(ctx context.Context, model string, messages []radiance.ChatMessage) (string, error) {
		// Studio asks the cloud only for short structured replies, which need no reasoning first.
		request := map[string]any{"model": radiance.GatewayModel(model), "messages": radiance.Wire(messages), "reasoning_effort": "none"}
		fitted := radiance.Model{ID: model}
		if all, err := listed.list(ctx); err == nil {
			for _, m := range all {
				if m.ID == radiance.GatewayModel(model) {
					fitted = m
					fitted.ID = model
					break
				}
			}
		}
		if format := radiance.ReplyFormat(radiance.Fit(ctx, fitted)); format != nil {
			request["response_format"] = format
		}
		if tokens := radiance.MaxTokens(ctx); tokens > 0 {
			request["max_tokens"] = tokens
		}
		if t := radiance.Temperature(ctx); t != nil {
			request["temperature"] = *t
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
