package chat

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func toolSchema(properties string, required string) json.RawMessage {
	return json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{` + properties + `},"required":[` + required + `]}`)
}

func (s *service) tools() map[string]plugin.Tool {
	promptSchema := toolSchema(`"model":{"type":"string"},"prompt":{"type":"string"}`, `"model","prompt"`)
	return map[string]plugin.Tool{
		"suggest_negative": {Description: "Suggest a negative prompt for a visual generation.", InputSchema: promptSchema, Call: s.assistantTool("negative")},
		"suggest_loras": {Description: "Suggest suitable LoRAs from the selected model's catalogue.", InputSchema: toolSchema(
			`"model":{"type":"string"},"prompt":{"type":"string"},"generationModel":{"type":"string"}`, `"model","prompt","generationModel"`), Call: s.assistantTool("loras")},
		"rewrite_prompt": {Description: "Enhance a generation prompt while preserving its intent.", InputSchema: promptSchema, Call: s.writer("Rewrite this media-generation prompt with concrete details. Preserve the subject and every stated requirement. Return only the rewritten prompt in American English.")},
		"suggest_prompt": {Description: "Suggest focused alternatives for a generation prompt.", InputSchema: promptSchema, Call: s.writer("Suggest three distinct, concrete improvements the user could choose for this media-generation prompt. Do not apply them automatically. Write in American English.")},
	}
}

func (s *service) writer(instruction string) func(context.Context, store.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
		if !a.Access.Features["promptAssistant"] {
			return nil, store.ErrForbidden
		}
		var args struct{ Model, Prompt string }
		if json.Unmarshal(raw, &args) != nil || strings.TrimSpace(args.Prompt) == "" || len(args.Prompt) > 16<<10 {
			return nil, plugin.ErrToolArguments
		}
		if _, err := s.model(ctx, a, args.Model); err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
		defer cancel()
		result, err := s.Radiance.Chat(ctx, args.Model, []radiance.ChatMessage{{Role: "system", Content: instruction}, {Role: "user", Content: args.Prompt}}, nil, nil)
		if err != nil {
			return nil, err
		}
		return map[string]string{"text": result.Content}, nil
	}
}
