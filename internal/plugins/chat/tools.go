package chat

import (
	"encoding/json"

	"github.com/maxexcloo/studio/internal/plugin"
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
		"rewrite_prompt": {Description: "Enhance a generation prompt while preserving its intent.", InputSchema: promptSchema, Call: s.assistantTool("rewrite")},
		"suggest_prompt": {Description: "Suggest focused alternatives for a generation prompt.", InputSchema: promptSchema, Call: s.assistantTool("suggest")},
	}
}
